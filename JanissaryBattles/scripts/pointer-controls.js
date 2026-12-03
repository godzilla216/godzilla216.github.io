"use strict";

// Keep a held drag on the game canvas, including when it crosses its edge.
// Register before the runtime, which creates the canvas after loading.
document.addEventListener("pointerdown", function (event) {
    const canvas = window.c3canvas;
    if (event.target !== canvas || !canvas || event.button !== 0) {
        return;
    }

    if (canvas.setPointerCapture && canvas.hasPointerCapture &&
            !canvas.hasPointerCapture(event.pointerId)) {
        canvas.setPointerCapture(event.pointerId);
    }
}, true);

// Browser drag-and-drop must not take over aiming with a mouse or trackpad.
document.addEventListener("dragstart", function (event) {
    if (event.target === window.c3canvas) {
        event.preventDefault();
    }
});
