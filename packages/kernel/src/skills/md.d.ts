/** SKILL.md files imported as text (`with { type: "text" }`), so they are embedded in the compiled binary. */
declare module "*.md" {
  const text: string
  export default text
}
