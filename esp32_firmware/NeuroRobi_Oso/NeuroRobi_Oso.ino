#include <WiFi.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <HTTPClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <Preferences.h>
#include <WiFiManager.h>   // Biblioteca "WiFiManager" de tzapu (Gestor de bibliotecas)
#include <time.h>
#include <math.h>
#include <esp_system.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include "telemetry.local.h"
#include "root_ca.h"

// =========================================================================
// NEUROROBI ESP32 38 PINES - OSO TERAPEUTICO CON ENVIO AL SERVIDOR
// =========================================================================
// Valores iniciales (telemetry.local.h). El portal Wi-Fi permite cambiarlos sin
// recompilar; lo configurado en el portal queda guardado en la memoria del ESP32.

#ifndef NEUROROBI_SERVER_URL
  #ifdef NEUROROBI_SERVER_IP   // Compatibilidad con la configuracion local anterior
    #define NEUROROBI_SERVER_URL "http://" NEUROROBI_SERVER_IP ":3001/api/telemetry"
  #else
    #define NEUROROBI_SERVER_URL ""
  #endif
#endif
#ifndef NEUROROBI_DEVICE_ID
  #define NEUROROBI_DEVICE_ID "oso-principal"
#endif
#ifndef NEUROROBI_DEVICE_KEY
  #define NEUROROBI_DEVICE_KEY ""
#endif
#ifndef NEUROROBI_PORTAL_PASSWORD
  #define NEUROROBI_PORTAL_PASSWORD "NeuroRobi2026"   // Minimo 8 caracteres
#endif

// Pines de hardware
const int FLEX_APRETON = 32;
const int SWITCH_IZQ   = 18;
const int SWITCH_DER   = 19;
const int SDA_PIN      = 21;
const int SCL_PIN      = 22;

// Muestreo y envio
const uint32_t PERIODO_MUESTREO_MS = 100;   // 10 lecturas por segundo
const int CAPACIDAD_BUFER = 300;            // 30 s de lecturas si se corta la red
const int MAX_LOTE = 25;                    // Lecturas por peticion (el servidor admite 50)
const uint32_t TOLERANCIA_SIN_SERVIDOR_MS = 15000;

Preferences prefs;
String serverUrl, deviceId, deviceKey;
volatile int umbralApreton = 600;            // Lo actualiza el servidor
volatile bool umbralPendiente = false;

Adafruit_SSD1306 display(128, 64, &Wire, -1);
bool oledOK = false;
bool mpuOK = false;
volatile bool servidorOK = false;
volatile bool therapyActive = false;
uint8_t mpuAddress = 0x68;

int flexIzq = 0;
bool apreton = false, switchIzq = false, switchDer = false;
float accX = 0, accY = 0, accZ = 0;
float giroX = 0, giroY = 0, giroZ = 0, movimiento = 0;
unsigned long tSensores = 0, tOLED = 0, tSerial = 0, tMPU = 0;
uint32_t secuencia = 0;

// ---------------------------------------------------------------- Bufer
struct Muestra { uint32_t seq; uint32_t ms; uint16_t flex; bool apreton, izq, der, mpu; float mov; };
Muestra bufer[CAPACIDAD_BUFER];
int inicioBufer = 0, totalBufer = 0;
volatile uint32_t descartadas = 0;
portMUX_TYPE muxBufer = portMUX_INITIALIZER_UNLOCKED;

void guardarMuestra(const Muestra& m) {
  portENTER_CRITICAL(&muxBufer);
  if (totalBufer == CAPACIDAD_BUFER) {   // Sin red demasiado tiempo: se pierde la mas antigua
    inicioBufer = (inicioBufer + 1) % CAPACIDAD_BUFER;
    totalBufer--;
    descartadas++;
  }
  bufer[(inicioBufer + totalBufer) % CAPACIDAD_BUFER] = m;
  totalBufer++;
  portEXIT_CRITICAL(&muxBufer);
}

int copiarMuestras(Muestra* destino, int maximo) {
  portENTER_CRITICAL(&muxBufer);
  int n = totalBufer < maximo ? totalBufer : maximo;
  for (int i = 0; i < n; ++i) destino[i] = bufer[(inicioBufer + i) % CAPACIDAD_BUFER];
  portEXIT_CRITICAL(&muxBufer);
  return n;
}

void quitarHasta(uint32_t seq) {   // Quita las muestras ya confirmadas por el servidor
  portENTER_CRITICAL(&muxBufer);
  while (totalBufer > 0 && bufer[inicioBufer].seq <= seq) {
    inicioBufer = (inicioBufer + 1) % CAPACIDAD_BUFER;
    totalBufer--;
  }
  portEXIT_CRITICAL(&muxBufer);
}

void vaciarBufer() {
  portENTER_CRITICAL(&muxBufer);
  inicioBufer = 0; totalBufer = 0;
  portEXIT_CRITICAL(&muxBufer);
}

// ---------------------------------------------------------------- Configuracion
void cargarConfiguracion() {
  prefs.begin("neurorobi", true);
  serverUrl = prefs.getString("url", NEUROROBI_SERVER_URL);
  deviceId  = prefs.getString("id", NEUROROBI_DEVICE_ID);
  deviceKey = prefs.getString("key", NEUROROBI_DEVICE_KEY);
  umbralApreton = prefs.getInt("umbral", 600);
  prefs.end();
}

void guardarUmbral() {
  prefs.begin("neurorobi", false);
  prefs.putInt("umbral", umbralApreton);
  prefs.end();
}

// ---------------------------------------------------------------- OLED y sensores
bool i2cPresente(uint8_t dir) {
  Wire.beginTransmission(dir);
  return Wire.endTransmission() == 0;
}

void mostrarTexto(const char* l1, const char* l2, const char* l3 = "", const char* l4 = "") {
  if (!oledOK) return;
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);
  display.setCursor(0, 0);  display.print(l1);
  display.setCursor(0, 18); display.print(l2);
  display.setCursor(0, 36); display.print(l3);
  display.setCursor(0, 52); display.print(l4);
  display.display();
}

void iniciarOLED() {
  uint8_t dir;
  if (i2cPresente(0x3C)) dir = 0x3C;
  else if (i2cPresente(0x3D)) dir = 0x3D;
  else { Serial.println("OLED no detectada (0x3C / 0x3D)"); return; }
  oledOK = display.begin(SSD1306_SWITCHCAPVCC, dir, true, false);
  if (!oledOK) { Serial.println("Error iniciando OLED"); return; }
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(2);
  display.setCursor(7, 12);
  display.print("NEUROROBI");
  display.setTextSize(1);
  display.setCursor(20, 45);
  display.print("Conectando...");
  display.display();
  Serial.printf("OLED OK 0x%02X\n", dir);
}

void iniciarMPU() {
  mpuOK = false;
  if (i2cPresente(0x68)) mpuAddress = 0x68;
  else if (i2cPresente(0x69)) mpuAddress = 0x69;
  else { Serial.println("MPU6050 no detectado"); return; }
  Wire.beginTransmission(mpuAddress);
  Wire.write(0x6B);
  Wire.write(0x00);
  mpuOK = (Wire.endTransmission() == 0);
  Serial.println(mpuOK ? "MPU6050 OK" : "Error al iniciar MPU6050");
}

void leerMPU() {
  if (!mpuOK) {
    movimiento = 0;
    if (millis() - tMPU >= 5000) { tMPU = millis(); iniciarMPU(); }
    return;
  }
  Wire.beginTransmission(mpuAddress);
  Wire.write(0x3B);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(mpuAddress, (uint8_t)14) != 14) {
    mpuOK = false;
    movimiento = 0;
    return;
  }
  int16_t ax = (int16_t)((Wire.read() << 8) | Wire.read());
  int16_t ay = (int16_t)((Wire.read() << 8) | Wire.read());
  int16_t az = (int16_t)((Wire.read() << 8) | Wire.read());
  Wire.read(); Wire.read(); // temperatura
  int16_t gx = (int16_t)((Wire.read() << 8) | Wire.read());
  int16_t gy = (int16_t)((Wire.read() << 8) | Wire.read());
  int16_t gz = (int16_t)((Wire.read() << 8) | Wire.read());
  accX = ax / 16384.0f; accY = ay / 16384.0f; accZ = az / 16384.0f;
  giroX = gx / 131.0f; giroY = gy / 131.0f; giroZ = gz / 131.0f;
  movimiento = constrain(sqrtf(giroX*giroX + giroY*giroY + giroZ*giroZ) / 3.0f, 0.0f, 100.0f);
}

void leerSensores() {
  long suma = 0;
  for (int i = 0; i < 16; ++i) suma += analogRead(FLEX_APRETON);
  flexIzq = suma / 16;
  apreton = flexIzq > umbralApreton;
  switchIzq = digitalRead(SWITCH_IZQ) == LOW;
  switchDer = digitalRead(SWITCH_DER) == LOW;
  leerMPU();
}

const char* nivelSacudida() {
  if (movimiento < 10) return "EN REPOSO";
  if (movimiento < 30) return "SUAVE";
  if (movimiento < 60) return "MODERADA";
  return "FUERTE";
}

void actualizarOLED() {
  if (!oledOK) return;
  if (serverUrl.length() == 0) { mostrarTexto("NEUROROBI", "SIN SERVIDOR", "Configuralo en el", "portal Wi-Fi"); return; }
  if (WiFi.status() != WL_CONNECTED) { mostrarTexto("NEUROROBI", "SIN WI-FI", "Reconectando...", ""); return; }
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);
  if (!therapyActive) {
    display.setCursor(0, 0); display.print("NEUROROBI LISTO");
    display.setCursor(0, 20); display.print(servidorOK ? "EN ESPERA" : "CONECTANDO...");
    display.setCursor(0, 38); display.print("EMPEZAR TERAPIA");
    display.setCursor(0, 52); display.print("DESDE LA WEB");
    display.display(); return;
  }
  display.setCursor(0, 0); display.print("PELUCHE NEUROROBI");
  display.setCursor(0, 16); display.print("APRETON: "); display.print(apreton ? "SI" : "NO");
  display.setCursor(0, 30); display.print("SACUDIDA:");
  display.setCursor(0, 42); display.print(mpuOK ? nivelSacudida() : "SIN SENSOR");
  display.setCursor(0, 55); display.print(servidorOK ? "SERVIDOR OK" : "SIN SERVIDOR...");
  display.display();
}

// ---------------------------------------------------------------- Wi-Fi y portal
bool esperarWiFi(uint32_t ms) {
  uint32_t inicio = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - inicio < ms) delay(200);
  return WiFi.status() == WL_CONNECTED;
}

// Punto de acceso "NeuroRobi-XXXX": desde el celular se elige la red Wi-Fi y se
// configuran la URL del servidor, el identificador y la clave del oso.
void abrirPortal() {
  char apName[24];
  snprintf(apName, sizeof apName, "NeuroRobi-%04X", (uint16_t)(ESP.getEfuseMac() >> 32));
  mostrarTexto("CONFIGURAR WI-FI", apName, "Clave: " NEUROROBI_PORTAL_PASSWORD, "Abrir 192.168.4.1");
  Serial.printf("Portal de configuracion: red %s, http://192.168.4.1\n", apName);

  WiFiManager wm;
  char url[200], id[65];
  strlcpy(url, serverUrl.c_str(), sizeof url);
  strlcpy(id, deviceId.c_str(), sizeof id);
  WiFiManagerParameter pUrl("url", "URL del servidor (https://.../api/telemetry)", url, sizeof url - 1);
  WiFiManagerParameter pId("id", "Identificador del oso", id, sizeof id - 1);
  WiFiManagerParameter pKey("key", "Clave del oso (vacio = conservar la actual)", "", 128);
  wm.addParameter(&pUrl);
  wm.addParameter(&pId);
  wm.addParameter(&pKey);
  bool guardar = false;
  wm.setSaveConfigCallback([&guardar]() { guardar = true; });
  wm.setSaveParamsCallback([&guardar]() { guardar = true; });
  wm.setBreakAfterConfig(true);
  wm.setConfigPortalTimeout(300);
  wm.setConnectTimeout(20);
  bool conectado = wm.startConfigPortal(apName, NEUROROBI_PORTAL_PASSWORD);

  if (guardar) {
    prefs.begin("neurorobi", false);
    String nuevaUrl = String(pUrl.getValue()); nuevaUrl.trim();
    String nuevoId = String(pId.getValue()); nuevoId.trim();
    String nuevaClave = String(pKey.getValue()); nuevaClave.trim();
    if (nuevaUrl.length()) prefs.putString("url", nuevaUrl);
    if (nuevoId.length()) prefs.putString("id", nuevoId);
    if (nuevaClave.length()) prefs.putString("key", nuevaClave);
    prefs.end();
    Serial.println("Configuracion guardada. Reiniciando...");
    delay(500);
    ESP.restart();
  }
  if (!conectado) {
    Serial.println("Portal sin cambios. Reiniciando...");
    delay(500);
    ESP.restart();
  }
}

void iniciarWiFi(bool forzarPortal) {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  if (!forzarPortal) {
    WiFi.begin();   // Red guardada por el portal
    if (!esperarWiFi(12000)) {
#ifdef NEUROROBI_WIFI_SSID
      Serial.println("Wi-Fi: probando la red de telemetry.local.h");
      WiFi.begin(NEUROROBI_WIFI_SSID, NEUROROBI_WIFI_PASSWORD);
      esperarWiFi(15000);
#endif
    }
  }
  if (forzarPortal || WiFi.status() != WL_CONNECTED) abrirPortal();
  Serial.print("Wi-Fi conectado. IP: ");
  Serial.println(WiFi.localIP());
  configTime(-5 * 3600, 0, "pool.ntp.org", "time.google.com");   // Hora de Ecuador
}

// Mantener los dos brazos pulsados al encender durante 3 s abre el portal.
bool brazosPulsadosAlEncender() {
  uint32_t inicio = millis();
  while (millis() - inicio < 3000) {
    if (digitalRead(SWITCH_IZQ) != LOW || digitalRead(SWITCH_DER) != LOW) return false;
    delay(50);
  }
  return true;
}

// ---------------------------------------------------------------- Envio
String construirLote(const Muestra* m, int n) {
  String j;
  j.reserve(48 + n * 120);
  j = "{\"deviceType\":\"oso\",\"readings\":[";
  for (int i = 0; i < n; ++i) {
    if (i) j += ',';
    j += "{\"seq\":" + String(m[i].seq);
    j += ",\"ms\":" + String(m[i].ms);
    j += ",\"flexIzq\":" + String(m[i].flex);
    j += ",\"apreton\":"; j += m[i].apreton ? "true" : "false";
    j += ",\"switchIzq\":"; j += m[i].izq ? "true" : "false";
    j += ",\"switchDer\":"; j += m[i].der ? "true" : "false";
    j += ",\"mpu\":"; j += m[i].mpu ? "true" : "false";
    j += ",\"movimiento\":" + String(m[i].mov, 1) + "}";
  }
  j += "]}";
  return j;
}

void leerUmbral(const String& respuesta) {
  int i = respuesta.indexOf("\"squeezeThreshold\":");
  if (i < 0) return;
  int valor = respuesta.substring(i + 19).toInt();
  if (valor >= 50 && valor <= 4000 && valor != umbralApreton) {
    umbralApreton = valor;
    umbralPendiente = true;
    Serial.printf("Umbral de apreton actualizado por el servidor: %d\n", valor);
  }
}

// Red en tarea independiente: no bloquea sensores ni OLED.
void telemetryTask(void*) {
  WiFiClientSecure clienteSeguro;
  WiFiClient clienteSimple;
  bool https = serverUrl.startsWith("https://");
  if (https) clienteSeguro.setCACert(NEUROROBI_ROOT_CA);
  // En el core ESP32 3.x ambos clientes derivan de NetworkClient.
  NetworkClient& cliente = https ? static_cast<NetworkClient&>(clienteSeguro) : clienteSimple;
  HTTPClient http;
  http.setReuse(true);
  http.setConnectTimeout(5000);
  http.setTimeout(5000);
  bool abierto = false;
  unsigned long ultimaPeticion = 0, ultimoOK = millis();
  static Muestra lote[MAX_LOTE];

  for (;;) {
    if (umbralPendiente) { umbralPendiente = false; guardarUmbral(); }
    if (serverUrl.length() == 0 || WiFi.status() != WL_CONNECTED) {
      servidorOK = false;
      if (abierto) { http.end(); abierto = false; }
      if (therapyActive && millis() - ultimoOK > TOLERANCIA_SIN_SERVIDOR_MS) { therapyActive = false; vaciarBufer(); }
      vTaskDelay(pdMS_TO_TICKS(200));
      continue;
    }
    if (!abierto) {
      if (!http.begin(cliente, serverUrl)) {
        Serial.println("URL de telemetria invalida");
        vTaskDelay(pdMS_TO_TICKS(5000));
        continue;
      }
      http.addHeader("Content-Type", "application/json");
      http.addHeader("x-device-key", deviceKey);
      http.addHeader("x-device-id", deviceId);
      abierto = true;
    }

    String cuerpo;
    int n = 0;
    if (therapyActive) {
      n = copiarMuestras(lote, MAX_LOTE);
      if (n == 0) { vTaskDelay(pdMS_TO_TICKS(20)); continue; }
      cuerpo = construirLote(lote, n);
    } else {
      if (millis() - ultimaPeticion < 1000) { vTaskDelay(pdMS_TO_TICKS(20)); continue; }
      cuerpo = "{\"deviceType\":\"oso\",\"heartbeat\":true}";
    }

    int codigo = http.POST(cuerpo);
    String respuesta = codigo > 0 ? http.getString() : "";
    ultimaPeticion = millis();
    servidorOK = codigo == 200;

    if (servidorOK) {
      ultimoOK = millis();
      if (n > 0) quitarHasta(lote[n - 1].seq);
      bool activa = respuesta.indexOf("\"therapyActive\":true") >= 0;
      if (activa != therapyActive) vaciarBufer();   // Inicio o fin de terapia: bufer limpio
      therapyActive = activa;
      leerUmbral(respuesta);
    } else {
      http.end();
      abierto = false;
      if (codigo == 401) Serial.println("Servidor HTTP 401: revisar la clave o el identificador del oso");
      else Serial.printf("Servidor HTTP: %d\n", codigo);
      if (codigo == 400 && n > 0) quitarHasta(lote[n - 1].seq);   // Lote rechazado: no reintentar
      if (therapyActive && millis() - ultimoOK > TOLERANCIA_SIN_SERVIDOR_MS) { therapyActive = false; vaciarBufer(); }
      vTaskDelay(pdMS_TO_TICKS(1000));
    }
  }
}

// ---------------------------------------------------------------- Programa
void setup() {
  Serial.begin(115200);
  delay(800);
  Serial.printf("NEUROROBI Wi-Fi | motivo de arranque: %d\n", (int)esp_reset_reason());
  pinMode(SWITCH_IZQ, INPUT_PULLUP);
  pinMode(SWITCH_DER, INPUT_PULLUP);
  analogReadResolution(12);
  analogSetPinAttenuation(FLEX_APRETON, ADC_11db);
  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(100000);
  Wire.setTimeOut(50);
  iniciarOLED();
  iniciarMPU();
  cargarConfiguracion();

  iniciarWiFi(brazosPulsadosAlEncender());
  Serial.printf("Servidor: %s | Oso: %s | Umbral: %d\n", serverUrl.c_str(), deviceId.c_str(), umbralApreton);
  if (deviceKey.length() == 0) Serial.println("Falta la clave del oso: configurala en el portal o en telemetry.local.h");

  xTaskCreate(telemetryTask, "telemetry", 16384, nullptr, 1, nullptr);
  Serial.println("Peluche listo. Esperando conexion con NeuroRobi.");
}

void loop() {
  // Lectura de sensores cada 100 ms; durante la terapia cada lectura va al bufer de envio.
  if (millis() - tSensores >= PERIODO_MUESTREO_MS) {
    tSensores = millis();
    switchIzq = digitalRead(SWITCH_IZQ) == LOW;
    switchDer = digitalRead(SWITCH_DER) == LOW;
    if (therapyActive) {
      leerSensores();
      Muestra m = { ++secuencia, (uint32_t)millis(), (uint16_t)flexIzq, apreton, switchIzq, switchDer, mpuOK, movimiento };
      guardarMuestra(m);
    }
  }

  if (millis() - tOLED >= 250) {
    tOLED = millis();
    actualizarOLED();
  }

  if (millis() - tSerial >= 1000) {
    tSerial = millis();
    Serial.printf("APRETON=%s | SW18=%d SW19=%d | SACUDIDA=%s | SRV=%s | BUFER=%d | PERDIDAS=%lu\n",
      apreton ? "SI" : "NO", switchIzq, switchDer, therapyActive ? nivelSacudida() : "EN ESPERA",
      servidorOK ? "OK(200)" : "ERROR", totalBufer, (unsigned long)descartadas);
  }
  delay(5);
}
