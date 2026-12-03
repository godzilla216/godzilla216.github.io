"use strict";

(() => {
    // These IDs match the eight cards in the original game picker.
    const games = ["Arena", "Arrow", "Axe", "Catapult", "Gun", "Mace", "Spear", "Sword"];
    const storageKey = "janissary-battles-enabled-games";
    let selected = games.map((_, id) => id);
    let runtime;

    try {
        const saved = JSON.parse(localStorage.getItem(storageKey));
        if (Array.isArray(saved)) {
            const valid = selected.filter(id => saved.includes(id));
            if (valid.length) selected = valid;
        }
    } catch (_) {
        // The selector also works when browser storage is unavailable.
    }

    // Called by the native picker before its roulette animation starts.
    window.JanissaryGameSelection = {
        pick(choose) {
            const alternatives = selected.filter(id => id !== runtime?.globalVars.lastGame);
            return choose(...(alternatives.length ? alternatives : selected));
        }
    };

    const root = document.createElement("div");
    root.id = "game-selection";
    root.hidden = true;
    root.innerHTML = `
        <button type="button" aria-haspopup="dialog" aria-controls="game-selection-dialog"></button>
        <dialog id="game-selection-dialog" aria-labelledby="game-selection-title" aria-describedby="game-selection-description">
            <h2 id="game-selection-title">Choose games</h2>
            <p id="game-selection-description">Play picks from your checked games. Your choices are saved automatically.</p>
            <fieldset>
                <legend>Select at least one game.</legend>
                ${games.map((name, id) => `<label><input type="checkbox" value="${id}">${name}</label>`).join("")}
            </fieldset>
            <div class="game-selection-actions">
                <button type="button" class="game-selection-all">Select all</button>
                <button type="button" class="game-selection-done">Done</button>
            </div>
        </dialog>`;
    document.body.appendChild(root);

    const trigger = root.querySelector("button");
    const dialog = root.querySelector("dialog");
    const inputs = [...root.querySelectorAll("input")];

    function refresh() {
        trigger.textContent = `Select games (${selected.length} selected)`;
        for (const input of inputs) {
            input.checked = selected.includes(Number(input.value));
            input.disabled = input.checked && selected.length === 1;
        }
    }

    function save() {
        try {
            localStorage.setItem(storageKey, JSON.stringify(selected));
        } catch (_) {
            // Keep using this session's choices if persistence is blocked.
        }
        refresh();
    }

    trigger.addEventListener("click", () => {
        dialog.showModal();
        document.documentElement.classList.add("game-selection-open");
    });
    dialog.addEventListener("close", () => {
        document.documentElement.classList.remove("game-selection-open");
    });
    root.querySelector(".game-selection-done").addEventListener("click", () => dialog.close());
    root.querySelector(".game-selection-all").addEventListener("click", () => {
        selected = games.map((_, id) => id);
        save();
    });
    dialog.addEventListener("change", () => {
        selected = inputs.filter(input => input.checked).map(input => Number(input.value));
        save();
    });

    // Menu interactions must not also click or aim through the game canvas.
    for (const event of ["pointerdown", "pointermove", "pointerup", "pointercancel",
        "mousedown", "mousemove", "mouseup", "touchstart", "touchmove", "touchend",
        "touchcancel", "keydown", "keyup", "dblclick", "wheel", "selectstart"]) {
        root.addEventListener(event, event => event.stopPropagation());
    }

    refresh();
    runOnStartup(gameRuntime => {
        runtime = gameRuntime;
        runtime.addEventListener("tick", () => {
            const layout = runtime.layout.name;
            const playButton = layout === "intro"
                ? runtime.objects.play_intro_btn.getFirstInstance()
                : runtime.objects.startButton.getFirstInstance();
            const visible = (layout === "intro" || layout === "menu") &&
                !!playButton && playButton.width > 1;
            if (!visible && dialog.open) dialog.close();
            root.hidden = !visible;
        });
    });
})();
