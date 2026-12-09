// Conversión entre el modelo normalizado (birthDate, catálogo de diagnósticos)
// y la forma que consume el frontend (age calculada, diagnosis como texto).
import { fail } from './security';

export const patientInclude = { diagnosis: { select: { name: true } } } as const;

export function ageFrom(birth: Date, now = new Date()): number {
    let age = now.getUTCFullYear() - birth.getUTCFullYear();
    const month = now.getUTCMonth() - birth.getUTCMonth();
    if (month < 0 || (month === 0 && now.getUTCDate() < birth.getUTCDate())) age--;
    return age;
}

export function presentPatient<T extends { birthDate: Date; diagnosis: { name: string } }>(p: T) {
    return { ...p, diagnosis: p.diagnosis.name, birthDate: p.birthDate.toISOString().slice(0, 10), age: ageFrom(p.birthDate) };
}

// Acepta 'AAAA-MM-DD'. Rechaza fechas futuras o de más de 120 años.
export function parseBirthDate(value: unknown): Date {
    const text = typeof value === 'string' ? value.trim() : '';
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    const date = match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : null;
    if (!date || date.toISOString().slice(0, 10) !== text) return fail(400, 'Fecha de nacimiento invalida');
    const age = ageFrom(date);
    if (date.getTime() > Date.now() || age > 120) return fail(400, 'La fecha de nacimiento debe corresponder a una edad entre 0 y 120 años');
    return date;
}

// Usa el diagnóstico del catálogo; si es nuevo, lo agrega.
export function diagnosisRef(value: unknown) {
    const name = typeof value === 'string' ? value.trim().slice(0, 2000) : '';
    if (!name) return fail(400, 'Diagnostico requerido');
    return { connectOrCreate: { where: { name }, create: { name } } };
}
