/** Markdown pack files are bundled as text by the Wrangler `Text` rule. */
declare module "*.md" {
  const content: string;
  export default content;
}
