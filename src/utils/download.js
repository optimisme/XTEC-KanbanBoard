// The name of a downloaded file: plain letters, digits and hyphens, so that
// every browser takes it from the header as it is.
export function fileSlug(text, fallback = 'projecte') {
  const slug = String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return slug || fallback;
}
