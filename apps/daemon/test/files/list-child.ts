// `tasma-daemon --list-files` from the source, for the tests: Node runs this
// file with its types stripped.

import { stdin, stdout } from "node:process";
import { serveFileList } from "../../src/files/child.ts";

await serveFileList(stdin, stdout);
