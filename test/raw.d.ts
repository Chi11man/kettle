// Vite's ?raw imports: a file's contents as a string (used to check the iOS project files).
declare module "*?raw" {
  const text: string;
  export default text;
}

// Vite's glob imports: every matching file, by path (used to check for the app's old name).
interface ImportMeta {
  glob<T>(pattern: string, options: { query: "?raw"; import: "default"; eager: true }): Record<string, T>;
}
