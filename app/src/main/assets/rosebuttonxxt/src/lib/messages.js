// Message types and storage keys shared by the background, the panel and the picker
// (docs/CONTRACT.md). The picker is a classic script and repeats these as literals;
// a test keeps the two in sync.

export const MSG = Object.freeze({
  PICK: "rbx:pick",
  PICKER_OFF: "rbx:picker-off",
  GET_STATE: "rbx:get-state",
  SET_ON: "rbx:set-on",
  ENABLE: "rbx:enable",
  DISABLE: "rbx:disable",
});

export const KEY = Object.freeze({
  LAST: "rbx:last",
  STATE: "rbx:state",
});

/** The page every surface shows: side panel, sidebar, or a tab. */
export const PANEL_PAGE = "src/panel.html";

/** The classic script injected into a tab that is turned on. */
export const PICKER_SCRIPT = "src/content/picker.js";
