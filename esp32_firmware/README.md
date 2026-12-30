# Firmware del oso NeuroRobi (ESP32)

El oso envía sus lecturas por HTTPS al backend publicado en Railway. También puede usarse con el backend local de la PC.

## 1. Preparar Arduino IDE

1. Selecciona la placa **ESP32 Dev Module** (core ESP32 3.x).
2. En el Gestor de bibliotecas instala:
   - **Adafruit GFX Library** y **Adafruit SSD1306**, con sus dependencias.
   - **WiFiManager** de tzapu (versión 2.0.17 o superior), para el portal Wi-Fi.

## 2. Registrar el oso y obtener su clave

En la web entra como superadministrador y abre **Administración → Dispositivos NeuroRobi → Registrar oso**. Anota el identificador y la clave, que solo se muestra una vez.

El oso `oso-principal` se crea solo al arrancar el backend si existe `TELEMETRY_API_KEY`. En ese caso su clave es el valor de esa variable.

## 3. Configurar y cargar el firmware

1. Copia `NeuroRobi_Oso/telemetry.local.h.example` como `NeuroRobi_Oso/telemetry.local.h`. Ese archivo no se sube a Git.
2. Completa:
   - `NEUROROBI_SERVER_URL`: `https://TU-BACKEND.up.railway.app/api/telemetry`. Es el dominio público de Railway más `/api/telemetry`.
   - `NEUROROBI_DEVICE_ID` y `NEUROROBI_DEVICE_KEY`: los del paso 2.
   - `NEUROROBI_WIFI_SSID` y `NEUROROBI_WIFI_PASSWORD`: red inicial de 2.4 GHz. Son opcionales.
   - `NEUROROBI_PORTAL_PASSWORD`: clave de la red de configuración, de al menos 8 caracteres.
3. Abre `NeuroRobi_Oso/NeuroRobi_Oso.ino` y cárgalo por USB.

La conexión HTTPS se valida con las autoridades raíz de `root_ca.h`: Let's Encrypt y Google Trust Services. Si el servidor usa otra autoridad, el monitor serie mostrará `Servidor HTTP: -1`.

## 4. Cambiar de red Wi-Fi sin recompilar (portal)

El portal se abre de dos formas:
- Al encender, si el oso no logra conectarse a ninguna red conocida.
- Si mantienes pulsados **los dos brazos durante 3 segundos al encender**.

Pasos:
1. La OLED muestra `CONFIGURAR WI-FI`, el nombre de la red (`NeuroRobi-XXXX`) y su clave.
2. Conéctate a esa red desde el celular. Si no se abre la página sola, entra a `http://192.168.4.1`.
3. Elige la red Wi-Fi del lugar y escribe su clave. En la misma página puedes cambiar la URL del servidor, el identificador y la clave del oso. Si dejas la clave vacía, se conserva la actual.
4. Al guardar, el oso se reinicia y se conecta. Lo configurado en el portal tiene prioridad sobre `telemetry.local.h`.

Si nadie usa el portal en 5 minutos, el oso se reinicia y vuelve a intentar conectarse.

## 5. Funcionamiento

- **En espera:** al conectarse, el oso envía una señal ligera cada segundo, sin lecturas de sensores.
- **Terapia:** en la web, en Telemetría en vivo, se elige el paciente y se pulsa **Empezar terapia**. El oso mide cada 100 ms. Cada lectura lleva un número de secuencia (`seq`) y el reloj del oso (`ms`), y se envía en lotes. Si la red se corta, el oso guarda hasta 30 s de lecturas y las reenvía al recuperar la conexión. Las lecturas perdidas aparecen como `PERDIDAS` en el monitor serie.
- **Fin:** al finalizar la terapia o salir de la vista, el servidor retira la autorización. Si el navegador pierde comunicación, la autorización vence en unos 12 s.

### Umbral del apretón

El sensor de apretón (GPIO32) cuenta un apretón cuando su lectura analógica (0–4095) supera el umbral. El valor inicial es 600.

Se ajusta para cada oso en **Administración → Dispositivos NeuroRobi → Editar**, sin recompilar. El oso recibe el valor nuevo en la siguiente respuesta del servidor y lo guarda en su memoria. El servidor aplica el mismo umbral a las lecturas recibidas.

Pines: apretón GPIO32, brazos (switches) GPIO18/19, I2C SDA21/SCL22 (OLED y MPU6050). La web muestra un índice relativo de sacudida de 0 a 10. No es una medición de fuerza ni un diagnóstico.

## 6. Modo USB (sin Wi-Fi en el oso)

1. Carga `NeuroRobi_USB/NeuroRobi_USB.ino`.
2. En la PC ejecuta:

   ```powershell
   .\iniciar-usb.ps1 -Puerto COM3 -Api https://TU-BACKEND.up.railway.app
   ```

El script lee el puerto serie y envía las lecturas en lotes al backend. La clave se toma de `NEUROROBI_DEVICE_KEY` (variable de entorno) o de `telemetry.local.h`. Sin `-Api` usa la URL de `telemetry.local.h` o, si no hay, el backend local.

## 7. Backend local (desarrollo)

Usa `#define NEUROROBI_SERVER_URL "http://IP-DE-LA-PC:3001/api/telemetry"`. La PC y el oso deben estar en la misma red y Windows debe permitir el puerto 3001.
