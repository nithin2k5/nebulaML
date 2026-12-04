"use client";

import { useCallback, useEffect, useState } from "react";

// "simple" shows the steps a first project needs; "all" shows every tool.
// Stored per browser. Simple is the default so a newcomer starts with eight
// tabs instead of sixteen; the sidebar switch brings the rest back, and a tab
// opened by link is always shown whatever the mode.

const KEY = "nebula_ui_mode";
const EVENT = "nebula-ui-mode-change";

export const UI_MODES = { SIMPLE: "simple", ALL: "all" };

function readMode() {
    try {
        return localStorage.getItem(KEY) === UI_MODES.ALL ? UI_MODES.ALL : UI_MODES.SIMPLE;
    } catch {
        return UI_MODES.SIMPLE;
    }
}

/** [mode, setMode]. Every component using it stays in step, across tabs too. */
export function useUiMode() {
    const [mode, setModeState] = useState(UI_MODES.SIMPLE);

    useEffect(() => {
        setModeState(readMode());
        const sync = () => setModeState(readMode());
        window.addEventListener(EVENT, sync);
        window.addEventListener("storage", sync);
        return () => {
            window.removeEventListener(EVENT, sync);
            window.removeEventListener("storage", sync);
        };
    }, []);

    const setMode = useCallback((next) => {
        try {
            localStorage.setItem(KEY, next);
        } catch {
            // Storage blocked: the switch still works for this page.
        }
        setModeState(next);
        window.dispatchEvent(new Event(EVENT));
    }, []);

    return [mode, setMode];
}
