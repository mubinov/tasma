import { bundledLanguages } from "shiki/langs";
import { expect, it } from "vitest";
import { fileLanguage } from "../../src/lib/file-language";

it.each([
  ["Dockerfile", "dockerfile"],
  ["Makefile", "makefile"],
  ["CMakeLists.txt", "cmake"],
  ["Gemfile", "ruby"],
  ["Rakefile", "ruby"],
  [".env", "dotenv"],
  [".bashrc", "bash"],
  [".zshrc", "zsh"],
  ["cart.h", "c"],
  ["cart.hpp", "cpp"],
  ["cart.cc", "cpp"],
  ["cart.cxx", "cpp"],
  ["cart.htm", "html"],
  ["cart.svg", "xml"],
  ["Info.plist", "xml"],
  ["cart.pyi", "python"],
  ["cart.patch", "diff"],
  ["cart.ex", "elixir"],
  ["cart.exs", "elixir"],
  ["cart.pl", "perl"],
  ["Cart.pm", "perl"],
])("gives %s the language %s, which Shiki has", (name, language) => {
  expect(fileLanguage(name)).toBe(language);
  expect(Object.hasOwn(bundledLanguages, language)).toBe(true);
});

it.each([
  ["notes.txt", "text"],
  ["output.ansi", "text"],
  ["cart.ts", "ts"],
  ["cart.test.tsx", "tsx"],
  ["cart.unknown", "unknown"],
  ["cart.constructor", "constructor"],
])("gives %s the language %s", (name, language) => {
  expect(fileLanguage(name)).toBe(language);
});

it.each([["DOCKERFILE", "dockerfile"], ["cmakelists.TXT", "cmake"], ["CART.H", "c"], ["README.MD", "md"]])(
  "ignores the letter case of %s",
  (name, language) => {
    expect(fileLanguage(name)).toBe(language);
  },
);

it.each(["LICENSE", "cart.", ""])("gives the name %j, with no extension, plain text", (name) => {
  expect(fileLanguage(name)).toBe("text");
});
