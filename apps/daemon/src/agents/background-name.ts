// The name of a background command. A name goes into the prompt of the agent
// and into the failure reason, so it must not break a line or reorder the text
// around it.

const NAME_LIMIT = 80;

export function oneLine(text: string | undefined): string {
  return (text ?? "").replace(/[\s\p{Cc}‪-‮⁦-⁩]+/gu, " ").trim();
}

export function commandName(text: string | undefined): string {
  return Array.from(oneLine(text)).slice(0, NAME_LIMIT).join("");
}
