const registrationDateFormatter = new Intl.DateTimeFormat('es-EC', {
  timeZone: 'America/Guayaquil',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function formatRegistrationDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : registrationDateFormatter.format(date);
}

// Fecha de hoy en Ecuador como 'AAAA-MM-DD' (límite máximo del selector de fecha).
export const todayISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guayaquil' }).format(new Date());

// Valida una fecha de nacimiento 'AAAA-MM-DD'; devuelve el mensaje de error o ''.
export function birthDateError(value: string): string {
  if (!value) return 'La fecha de nacimiento es requerida.';
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return 'Ingrese una fecha válida.';
  if (value > todayISO()) return 'La fecha de nacimiento no puede ser futura.';
  const limit = new Date(); limit.setUTCFullYear(limit.getUTCFullYear() - 120);
  if (date < limit) return 'La fecha corresponde a más de 120 años.';
  return '';
}
