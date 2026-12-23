import {
  createHighlighterCore,
  guessEmbeddedLanguages,
  isSpecialLang,
  type GrammarState,
  type HighlighterCore,
} from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { bundledLanguages, type BundledLanguage } from "shiki/langs";
import { bundledThemes } from "shiki/themes";
import { splitLines } from "./code-text";

export type Hast = ReturnType<HighlighterCore["codeToHast"]>;

export type TokenizeRequest = { id: number; code: string; language: string };

/** A reply with no `hast` keeps the block plain. */
export type TokenizeReply = { id: number; hast?: Hast };

export type CodeToken = { text: string; style?: { color: string } };

/** Starts a text in place of the text before it. Its reply has the first part. */
export type TextRequest = { id: number; text: string; language: string };

/** Asks for the next part of the text. It is valid only after a reply that is not `done`. */
export type PartRequest = { id: number };

export type PartReply = {
  id: number;
  /** The lines after those of the reply before it. */
  lines: CodeToken[][];
  /** The text has no more colours. */
  done: boolean;
};

export type WorkerRequest = TokenizeRequest | TextRequest | PartRequest;

export type WorkerReply = TokenizeReply | PartReply;

type Tokenize = {
  (request: TokenizeRequest): Promise<TokenizeReply>;
  (request: TextRequest | PartRequest): Promise<PartReply>;
  (request: WorkerRequest): Promise<WorkerReply>;
};

type StartedText = { lines: string[]; language: string; next: number; state?: GrammarState | undefined };

const PART_LINES = 200;

const OPTIONS = {
  themes: { light: "github-light-default", dark: "github-dark-default" },
  defaultColor: "light-dark()",
  tokenizeMaxLineLength: 1_000,
  // Shiki counts the compile of a grammar in the time limit of a line, so a
  // limit can cut the first line of the first block of a large grammar.
  tokenizeTimeLimit: 0,
} as const;

function isBundled(language: string): language is BundledLanguage {
  return Object.hasOwn(bundledLanguages, language);
}

/** Loads the grammar of `language` and of the languages embedded in `code`, and names the grammar to use. */
async function loadLanguage(highlighter: HighlighterCore, code: string, language: string): Promise<string> {
  if (!isBundled(language)) return isSpecialLang(language) ? language : "plaintext";
  const loaded = highlighter.getLoadedLanguages();
  const missing = [language, ...guessEmbeddedLanguages(code, language)]
    .filter(isBundled)
    .filter((name) => !loaded.includes(name));
  await highlighter.loadLanguage(...missing.map((name) => bundledLanguages[name]));
  return language;
}

/** Colours the next part of `started`, and moves `started` past it. */
function colorPart(highlighter: HighlighterCore, started: StartedText): Omit<PartReply, "id"> {
  // Shiki splits at `\r?\n`. With `\n` alone, it also takes a `\r` from the end of a line.
  const code = started.lines.slice(started.next, started.next + PART_LINES).join("\r\n");
  const { tokens, grammarState } = highlighter.codeToTokens(code, {
    ...OPTIONS,
    lang: started.language,
    grammarState: started.state,
  });
  started.next += PART_LINES;
  started.state = grammarState;
  return {
    lines: tokens.map((line) =>
      line.map(({ content, htmlStyle }) => {
        // A line that is too long to tokenize has no colour.
        const { color } = htmlStyle as { color?: string };
        return color === undefined ? { text: content } : { text: content, style: { color } };
      }),
    ),
    done: started.next >= started.lines.length,
  };
}

/** The Shiki tokenizer of the highlighter worker. It runs one request at a time. */
export function createTokenizer(): Tokenize {
  const highlighter = createHighlighterCore({
    // With a target after ES2018, WebKit gives the line after a `//` comment the
    // comment colour. `forgiving` skips the patterns that ES2018 cannot express.
    engine: createJavaScriptRegexEngine({ target: "ES2018", forgiving: true }),
    themes: [bundledThemes[OPTIONS.themes.light], bundledThemes[OPTIONS.themes.dark]],
  });
  let started: StartedText | undefined;

  async function tokenizeBlock({ id, code, language }: TokenizeRequest): Promise<TokenizeReply> {
    try {
      const ready = await highlighter;
      const lang = await loadLanguage(ready, code, language);
      return { id, hast: ready.codeToHast(code, { ...OPTIONS, lang }) };
    } catch {
      return { id };
    }
  }

  async function tokenizePart(request: TextRequest | PartRequest): Promise<PartReply> {
    const { id } = request;
    try {
      const ready = await highlighter;
      if ("text" in request) {
        const { text, language } = request;
        if (!isBundled(language)) return { id, lines: [], done: true };
        // A grammar that loads between two parts can make the saved state invalid, so all of them load here.
        await loadLanguage(ready, text, language);
        started = { lines: splitLines(text), language, next: 0 };
      }
      const part = colorPart(ready, started!);
      if (part.done) started = undefined;
      return { id, ...part };
    } catch {
      return { id, lines: [], done: true };
    }
  }

  return ((request: WorkerRequest) => ("code" in request ? tokenizeBlock(request) : tokenizePart(request))) as Tokenize;
}
