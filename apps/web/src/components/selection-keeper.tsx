import { Component, type ReactNode, type RefObject } from "react";
import { pointAt, samePosition, selectionEnds, type SelectionEnds } from "../lib/code-selection";

type SelectionKeeperProps = { content: RefObject<HTMLElement | null>; text: string; children: ReactNode };

/**
 * Keeps the selection when a commit replaces the DOM of a line that has an end
 * of it, and removes the selection when the text changes. A class, because only
 * `getSnapshotBeforeUpdate` can read the selection before the DOM changes.
 */
export class SelectionKeeper extends Component<SelectionKeeperProps> {
  override getSnapshotBeforeUpdate(): SelectionEnds {
    return selectionEnds(this.props.content.current!);
  }

  override componentDidUpdate(previous: SelectionKeeperProps, _state: unknown, { anchor, focus }: SelectionEnds): void {
    if (anchor === undefined && focus === undefined) {
      return;
    }
    const selection = document.getSelection()!;
    if (previous.text !== this.props.text) {
      selection.removeAllRanges();
      return;
    }

    const content = this.props.content.current!;
    const now = selectionEnds(content);
    if (samePosition(anchor, now.anchor) && samePosition(focus, now.focus)) {
      return;
    }
    // An end outside the lines did not move.
    const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
    const anchorPoint = anchor === undefined ? [anchorNode!, anchorOffset] as const : pointAt(content, anchor);
    const focusPoint = focus === undefined ? [focusNode!, focusOffset] as const : pointAt(content, focus);
    // The user can select again between the draw of the lines and its commit, which then removes a line with an end.
    if (anchorPoint !== undefined && focusPoint !== undefined) {
      selection.setBaseAndExtent(...anchorPoint, ...focusPoint);
    }
  }

  override render(): ReactNode {
    return this.props.children;
  }
}
