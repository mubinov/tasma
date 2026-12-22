// The name of a background command, and the name and the role of a subagent.
// Each goes into a prompt of the agent, a failure reason or a row of the app, so
// it must not break a line or reorder the text around it.

const NAME_LIMIT = 80;

export function oneLine(text: string | undefined): string {
  return (text ?? "").replace(/[\s\p{Cc}‪-‮⁦-⁩]+/gu, " ").trim();
}

export function shortName(text: string | undefined): string {
  return Array.from(oneLine(text)).slice(0, NAME_LIMIT).join("");
}
