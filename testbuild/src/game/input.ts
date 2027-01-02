// Unified input: keyboard, mouse, DualShock (Gamepad API) and on-screen buttons.

export type Action =
  | 'cross' | 'circle' | 'square' | 'triangle'
  | 'r1' | 'l1' | 'start' | 'prof' | 'map' | 'flask'
  | 'up' | 'down' | 'left' | 'right';

const KEY_TO_ACTION: Record<string, Action> = {
  KeyE: 'cross', Enter: 'cross',
  Space: 'circle',
  KeyJ: 'square', KeyX: 'square',
  KeyK: 'triangle', KeyC: 'triangle',
  KeyF: 'r1',
  Tab: 'l1', KeyL: 'l1',
  Escape: 'start',
  KeyP: 'prof',
  KeyM: 'map',
  KeyR: 'flask', Digit1: 'flask',
  KeyW: 'up', ArrowUp: 'up',
  KeyS: 'down', ArrowDown: 'down',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
};

// W3C standard gamepad mapping (PlayStation DualShock / DualSense):
// 0 = Cross, 1 = Circle, 2 = Square, 3 = Triangle, 4 = L1, 5 = R1, 8 = Select, 9 = Start
const PAD_TO_ACTION: Record<number, Action> = {
  0: 'cross',
  1: 'circle',
  2: 'square',
  3: 'triangle',
  4: 'l1',
  5: 'r1',
  8: 'prof',     // SELECT toggles scanline profiler (repo main.c behaviour)
  9: 'start',
  12: 'up',
  13: 'down',
  14: 'left',
  15: 'right',
};

export class InputManager {
  held = new Set<Action>();
  pressed = new Set<Action>();
  private keysDown = new Set<string>();
  private virtualHeld = new Set<Action>();
  private prevPadHeld = new Set<Action>();
  private padStickX = 0;
  private padStickY = 0;
  private padLookX = 0;
  camTurnLeftHeld = false;
  camTurnRightHeld = false;
  stickX = 0; // virtual on-screen stick (-1..1)
  stickY = 0;
  effMoveX = 0;
  effMoveY = 0;
  lookX = 0;
  captureKeys = false;
  hasInteracted = false;
  onFirstInteract?: () => void;

  private handleKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
    if (!this.captureKeys) return;

    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) {
      e.preventDefault();
    }
    this.audioWake();
    this.keysDown.add(e.code);
    const act = KEY_TO_ACTION[e.code];
    if (act && !e.repeat) {
      if (!this.held.has(act)) this.pressed.add(act);
      this.held.add(act);
    }
    if (e.code === 'ArrowLeft') this.camTurnLeftHeld = true;
    if (e.code === 'ArrowRight') this.camTurnRightHeld = true;
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    this.keysDown.delete(e.code);
    const act = KEY_TO_ACTION[e.code];
    if (act) {
      const stillDown = Object.entries(KEY_TO_ACTION).some(([code, a]) => a === act && this.keysDown.has(code));
      if (!stillDown && !this.virtualHeld.has(act)) this.held.delete(act);
    }
    if (e.code === 'ArrowLeft') this.camTurnLeftHeld = false;
    if (e.code === 'ArrowRight') this.camTurnRightHeld = false;
  };

  private handleBlur = () => {
    this.keysDown.clear();
    this.held.clear();
    this.camTurnLeftHeld = false;
    this.camTurnRightHeld = false;
    this.stickX = 0;
    this.stickY = 0;
  };

  private audioWake() {
    if (!this.hasInteracted) {
      this.hasInteracted = true;
      this.onFirstInteract?.();
    }
  }

  attach() {
    window.addEventListener('keydown', this.handleKeyDown, { capture: true });
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
  }

  detach() {
    window.removeEventListener('keydown', this.handleKeyDown, { capture: true });
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
  }

  pressVirtual(action: Action, down: boolean) {
    this.audioWake();
    if (down) {
      this.virtualHeld.add(action);
      if (!this.held.has(action)) this.pressed.add(action);
      this.held.add(action);
    } else {
      this.virtualHeld.delete(action);
      const alsoKey = Object.entries(KEY_TO_ACTION).some(([code, a]) => a === action && this.keysDown.has(code));
      if (!alsoKey) this.held.delete(action);
    }
  }

  tapVirtual(action: Action) {
    this.pressVirtual(action, true);
    setTimeout(() => this.pressVirtual(action, false), 95);
  }

  releaseAllVirtual() {
    this.virtualHeld.clear();
    this.stickX = 0;
    this.stickY = 0;
  }

  keyDown(code: string): boolean {
    return this.keysDown.has(code);
  }

  beginFrame() {
    // Poll standard gamepads
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = Array.from(pads).find((p) => p && p.connected) || null;
    this.padStickX = 0;
    this.padStickY = 0;
    this.padLookX = 0;
    if (pad) {
      const nowHeld = new Set<Action>();
      for (const [idxStr, action] of Object.entries(PAD_TO_ACTION)) {
        const btn = pad.buttons[Number(idxStr)];
        if (btn && (btn.pressed || btn.value > 0.5)) nowHeld.add(action);
      }
      for (const a of nowHeld) {
        if (!this.prevPadHeld.has(a)) this.pressed.add(a);
        this.held.add(a);
      }
      for (const a of this.prevPadHeld) {
        if (!nowHeld.has(a) && !this.virtualHeld.has(a)) this.held.delete(a);
      }
      this.prevPadHeld = nowHeld;

      const dz = (v: number) => (Math.abs(v) < 0.2 ? 0 : v);
      this.padStickX = dz(pad.axes[0] || 0);
      this.padStickY = dz(pad.axes[1] || 0);
      this.padLookX = dz(pad.axes[2] || 0);
      if (pad.buttons[11]?.pressed && !this.held.has('l1')) {
        this.pressed.add('l1');
      }
      if (pad.buttons[6]?.pressed) this.held.add('flask');
      if (!pad.buttons[6]?.pressed && !this.keysDown.has('KeyR') && !this.virtualHeld.has('flask')) {
        this.held.delete('flask');
      }
    }

    const dpadX = (this.virtualHeld.has('right') ? 1 : 0) - (this.virtualHeld.has('left') ? 1 : 0);
    const dpadY = (this.virtualHeld.has('up') ? 1 : 0) - (this.virtualHeld.has('down') ? 1 : 0);

    let mx = (this.keysDown.has('KeyD') ? 1 : 0) - (this.keysDown.has('KeyA') ? 1 : 0);
    let my = ((this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp')) ? 1 : 0) -
             ((this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown')) ? 1 : 0);
    mx += dpadX + this.stickX + this.padStickX;
    my += dpadY - this.stickY + (-this.padStickY);

    const len = Math.hypot(mx, my);
    this.effMoveX = len > 1 ? mx / len : mx;
    this.effMoveY = len > 1 ? my / len : my;

    const camKey = (this.camTurnRightHeld ? 1 : 0) - (this.camTurnLeftHeld ? 1 : 0);
    this.lookX = camKey + this.padLookX; // +1 = turn view to screen right
  }

  endFrame() {
    this.pressed.clear();
  }
}
