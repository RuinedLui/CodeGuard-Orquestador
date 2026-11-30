import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function loadEnv(): void {
  const file = resolve(process.cwd(), '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}
export function envInt(name: string, fallback: number, min: number, max: number): number {
  const text = process.env[name];
  if (!text) return fallback;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}
export function envBool(name: string, fallback = false): boolean {
  const val = process.env[name];
  if (val === undefined) return fallback;
  return val === '1' || val.toLowerCase() === 'true';
}
