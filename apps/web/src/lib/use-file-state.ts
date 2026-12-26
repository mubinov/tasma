import { useState } from "react";
import type { ProjectFileRead } from "../api/queries";
import { notShownWords } from "./not-shown-words";

export type FileState = {
  /** What the tab says about the file. Empty when the tab has nothing to say. */
  words: string;
  /** The tab shows the last version of the file under the words. */
  last: boolean;
};

const NOTHING: FileState = { words: "", last: false };

function failureWords(name: string, failure: NonNullable<ProjectFileRead["failure"]>): string {
  switch (failure) {
    case "file-not-found":
      return `${name} does not exist.`;
    case "file-too-large":
      return `${name} is too large to show.`;
    case "file-not-text":
      return `${name} is not a text file or a picture.`;
    default:
      return `${name} cannot be read.`;
  }
}

/** `shows` is false when the tab has no content of the file to show. */
function stateOf(name: string, failure: ProjectFileRead["failure"], shows: boolean): FileState {
  if (failure === undefined) {
    return shows ? NOTHING : { words: notShownWords(name), last: false };
  }
  const words = failureWords(name, failure);
  return { words: shows ? `${words} This is the last version.` : words, last: shows };
}

/** The tries to load the picture of a file. */
type PictureLoad = {
  /** `undefined` while the file is not a picture. */
  version: string | undefined;
  /** The last read was good. */
  readable: boolean;
  attempt: number;
  /** `undefined` until the end of the try. */
  loaded: boolean | undefined;
  /** A failure of the running try starts another one, because the last read came good during it. */
  again: boolean;
};

/**
 * The state of a file in its tab. For a picture, `attempt` numbers the tries to
 * load it, and `onEnd` takes the end of each one. A try starts for a new
 * version, and for the first good read after a failed one when no picture
 * shows: after a restart of the daemon, the version is the same. A try that runs
 * at that read ends first: WebKit gives a second element with the same address
 * the request of the first one. The state stays during a try.
 */
export function useFileState(
  name: string,
  read: ProjectFileRead | undefined,
): { state: FileState; attempt: number; onEnd: (loaded: boolean) => void } {
  const version = read?.file?.kind === "image" ? read.file.version : undefined;
  const readable = read?.failure === undefined;
  const [storedLoad, setStoredLoad] = useState<PictureLoad>({
    version, readable, attempt: 0, loaded: undefined, again: false,
  });
  const [lastState, setLastState] = useState(NOTHING);
  let load = storedLoad;

  if (version !== load.version || readable !== load.readable) {
    load = version !== load.version || (readable && load.loaded === false)
      ? { version, readable, attempt: load.attempt + 1, loaded: undefined, again: false }
      : { ...load, readable, again: readable && load.loaded === undefined };
    setStoredLoad(load);
  }

  let state = lastState;
  if (version === undefined) {
    state = read === undefined ? NOTHING : stateOf(name, read.failure, read.file !== undefined);
  } else if (load.loaded !== undefined) {
    state = stateOf(name, read?.failure, load.loaded);
  }
  if (state.words !== lastState.words) {
    setLastState(state);
  }

  return {
    state,
    attempt: load.attempt,
    onEnd: (loaded) => {
      setStoredLoad((current) => (current.again && !loaded
        ? { ...current, attempt: current.attempt + 1, again: false }
        : { ...current, loaded }));
    },
  };
}
