// Vite's ?raw imports: a file's contents as a string (used to check the iOS project files).
declare module "*?raw" {
  const text: string;
  export default text;
}
