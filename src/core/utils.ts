export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b[a-z]\.\s*/g, '')
    .replace(/,?\s*(jr\.?|sr\.?|ii|iii|iv)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripColor(text: string): string {
  // ANSI escape codes
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

export function noColor(): boolean {
  return process.env.NO_COLOR !== undefined || process.env.NO_COLOR === '1';
}

export function isTTY(): boolean {
  return process.stdout.isTTY === true;
}

export function log(message: string, quiet = false): void {
  if (!quiet) process.stderr.write(message + '\n');
}
