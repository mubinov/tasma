const NAMES = new Map([
  ["dockerfile", "dockerfile"],
  ["makefile", "makefile"],
  ["cmakelists.txt", "cmake"],
  ["gemfile", "ruby"],
  ["rakefile", "ruby"],
  [".env", "dotenv"],
  [".bashrc", "bash"],
  [".zshrc", "zsh"],
]);

/** The extensions that are not the name of their language in Shiki. */
const EXTENSIONS = new Map([
  ["h", "c"],
  ["hpp", "cpp"],
  ["cc", "cpp"],
  ["cxx", "cpp"],
  ["htm", "html"],
  ["svg", "xml"],
  ["plist", "xml"],
  ["pyi", "python"],
  ["patch", "diff"],
  ["ex", "elixir"],
  ["exs", "elixir"],
  ["pl", "perl"],
  ["pm", "perl"],
  ["txt", "text"],
  ["ansi", "text"],
]);

/**
 * The language of a file name for `useCodeColors`. It can be a name that Shiki
 * does not have; the text is then plain.
 */
export function fileLanguage(name: string): string {
  const lower = name.toLowerCase();
  const extension = /\.([^.]+)$/.exec(lower)?.[1] ?? "text";
  return NAMES.get(lower) ?? EXTENSIONS.get(extension) ?? extension;
}
