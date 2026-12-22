// Imported as text / binary by wrangler's module rules (wrangler.toml) and by vitest's loader (vitest.config.ts).
declare module "*.html" {
  const text: string;
  export default text;
}
declare module "*.client.js" {
  const text: string;
  export default text;
}
declare module "*.png" {
  const data: ArrayBuffer;
  export default data;
}
