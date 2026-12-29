import { Node, textblockTypeInputRule } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";

import { blockId, uuid } from "../types";

/** Set on a change made by pressing a ring: it is saved at once. */
export const TICKED_NOW = "noteTickedNow";

const RING = '<span class="ui-tick" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 22 22"><circle cx="11" cy="11" r="9.5"></circle><path d="M6.8 11.4l2.9 2.8 5.5-6"></path></svg></span>';

/**
 * A line to tick among the words of a note: the ring is a button, the words
 * are typed like any other line. Enter makes the next one, Enter or
 * Backspace on an empty one makes it words again, and ``[]`` with a space at
 * the start of a line makes one.
 */
export const TickBlock = Node.create({
  name: "tick",
  group: "block",
  content: "text*",
  marks: "",
  defining: true,

  addAttributes() {
    return {
      id: { default: null, keepOnSplit: false, parseHTML: () => null, renderHTML: () => ({}) },
      checked: { default: false, keepOnSplit: false, parseHTML: (el) => el.hasAttribute("data-done"), renderHTML: (a) => (a.checked ? { "data-done": "" } : {}) },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-note-tick]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", { "data-note-tick": "", ...HTMLAttributes }, 0];
  },
  // Copied into something else, it still says what was done.
  renderText({ node }) {
    return `${node.attrs.checked ? "☑" : "☐"} ${node.textContent}`;
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let now = node;
      const dom = document.createElement("div");
      dom.className = "note-tick";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.contentEditable = "false";
      btn.setAttribute("role", "checkbox");
      btn.innerHTML = RING;
      const ring = btn.firstElementChild as HTMLElement;
      const box = document.createElement("div");
      box.className = "note-tick-words";
      const contentDOM = document.createElement("span");
      box.append(contentDOM);
      dom.append(btn, box);
      const draw = () => {
        const done = !!now.attrs.checked;
        dom.toggleAttribute("data-done", done);
        ring.toggleAttribute("data-done", done);
        btn.setAttribute("aria-checked", String(done));
        btn.setAttribute("aria-label", now.textContent.trim() || "Empty line");
        btn.disabled = !editor.isEditable;
      };
      draw();
      // Ticking never moves the cursor, and so never opens a phone's keyboard.
      btn.addEventListener("mousedown", (e) => e.preventDefault());
      btn.addEventListener("click", () => {
        const pos = getPos();
        if (!editor.isEditable || typeof pos !== "number") return;
        const done = !now.attrs.checked;
        if (done) {
          ring.setAttribute("data-pop", "");
          try {
            navigator.vibrate?.(8);
          } catch {
            // not allowed: nothing to feel
          }
        } else ring.removeAttribute("data-pop");
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...now.attrs, checked: done }).setMeta("addToHistory", false).setMeta(TICKED_NOW, true));
      });
      return {
        dom,
        contentDOM,
        update: (next) => {
          if (next.type !== now.type) return false;
          now = next;
          draw();
          return true;
        },
        stopEvent: (e) => btn.contains(e.target as globalThis.Node | null),
        ignoreMutation: (m) => m.type !== "selection" && !contentDOM.contains(m.target),
      };
    };
  },

  addInputRules() {
    return [textblockTypeInputRule({ find: /^\s*(?:-\s*)?\[\s?\]\s$/, type: this.type })];
  },

  addKeyboardShortcuts() {
    const here = () => {
      const { selection } = this.editor.state;
      const { $from, empty } = selection;
      return $from.parent.type.name === this.name ? { node: $from.parent, offset: $from.parentOffset, empty, start: $from.before() } : null;
    };
    return {
      Enter: () => {
        const at = here();
        if (!at) return false;
        if (!at.node.content.size) return this.editor.commands.setNode("paragraph");
        // At its start: an empty line above, and this one stays what it is.
        if (at.empty && at.offset === 0) return this.editor.commands.insertContentAt(at.start, { type: this.name }, { updateSelection: false });
        // At its end a plain split would go on in words; here comes the next one to tick.
        return this.editor.commands.command(({ tr, dispatch }) => {
          if (dispatch) {
            tr.deleteSelection();
            tr.split(tr.selection.from, 1, [{ type: this.type, attrs: { id: null, checked: false } }]).scrollIntoView();
          }
          return true;
        });
      },
      "Mod-Enter": () => {
        const at = here();
        if (!at) return false;
        this.editor.view.dispatch(this.editor.state.tr.setNodeMarkup(at.start, undefined, { ...at.node.attrs, checked: !at.node.attrs.checked }).setMeta(TICKED_NOW, true));
        return true;
      },
      Backspace: () => {
        const at = here();
        if (!at || !at.empty || at.offset !== 0) return false;
        return this.editor.commands.setNode("paragraph");
      },
    };
  },
});

/** Every line has an id of its own: a short one for words, an item's for a
 *  line to tick. What is pasted or split off gets a new one. */
export const giveIds = () =>
  new Plugin({
    appendTransaction: (trs, _old, state) => {
      if (!trs.some((t) => t.docChanged)) return null;
      const seen = new Set<string>();
      let tr = state.tr;
      let changed = false;
      state.doc.forEach((node, pos) => {
        const name = node.type.name;
        if (name !== "paragraph" && name !== "heading" && name !== "tick") return;
        const id = node.attrs.id as string | null;
        // Words made into a line to tick still have a short one.
        if (!id || seen.has(id) || (name === "tick" ? id.length !== 36 : id.length === 36)) {
          tr = tr.setNodeMarkup(pos, undefined, { ...node.attrs, id: name === "tick" ? uuid() : blockId() });
          changed = true;
        } else seen.add(id);
      });
      return changed ? tr.setMeta("addToHistory", false) : null;
    },
  });
