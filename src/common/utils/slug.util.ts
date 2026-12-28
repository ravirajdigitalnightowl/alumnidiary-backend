import crypto from 'node:crypto';

export function toSlug(input: string): string {
  const base = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  return base || `item-${crypto.randomBytes(3).toString('hex')}`;
}

export function withRandomSuffix(slug: string): string {
  return `${slug}-${crypto.randomBytes(2).toString('hex')}`;
}
