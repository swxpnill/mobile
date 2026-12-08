import { Platform } from 'react-native';

/** "Samsung SM-A125F" for Signed-in phones: brand and model, at most 60 characters, or undefined. */
export function deviceNameFrom(c: { Brand?: unknown; Model?: unknown; Manufacturer?: unknown }): string | undefined {
  const brand = typeof c.Brand === 'string' ? c.Brand : typeof c.Manufacturer === 'string' ? c.Manufacturer : '';
  const model = typeof c.Model === 'string' ? c.Model : '';
  const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
  const name = [cap(brand), model.startsWith(brand) ? model.slice(brand.length).trim() : model]
    .filter(Boolean)
    .join(' ')
    .replace(/\p{Cc}/gu, '')
    .trim()
    .slice(0, 60)
    .trim();
  return name || undefined;
}

/** This phone's name, from the OS. */
export function deviceName(): string | undefined {
  return deviceNameFrom(Platform.constants as Record<string, unknown>);
}
