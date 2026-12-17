import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Gamepad2,
  Keyboard,
  MousePointer2,
  Pencil,
  Plus,
  Smartphone,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  DEFAULT_MOUSE_LAYOUT,
  GAMEPAD_CONSTRAINTS,
  GAMEPAD_CONTROL_IDS,
  KEY_OPTIONS,
  clampBox,
  cloneProfile,
  keyOption,
  loadActiveProfileId,
  loadProfiles,
  makeKeyBinding,
  saveProfiles,
  storeActiveProfileId,
  type GameProfile,
  type GamepadControlId,
  type KeyBinding,
  type LayoutBox,
} from "../lib/gaming";

type PadMode = "xbox" | "keyboard";

type GamingControlsProps = {
  sendControl: (payload: Record<string, unknown>) => void;
  onClose: () => void;
};

const BUTTON_INDEX: Record<string, number> = {
  A: 0,
  B: 1,
  X: 2,
  Y: 3,
  LB: 4,
  RB: 5,
  LT: 6,
  RT: 7,
  back: 8,
  start: 9,
  "dpad-up": 12,
  "dpad-down": 13,
  "dpad-left": 14,
  "dpad-right": 15,
};

type DragState = {
  id: string;
  action: "move" | "resize";
  pointerId: number;
  startX: number;
  startY: number;
  box: LayoutBox;
};

function boxStyle(box: LayoutBox): CSSProperties {
  return {
    left: `${box.x * 100}%`,
    top: `${box.y * 100}%`,
    width: `${box.w * 100}%`,
    height: `${box.h * 100}%`,
  };
}

function HoldButton({
  className,
  children,
  onHold,
  editing,
  title,
}: {
  className?: string;
  children: ReactNode;
  onHold: (down: boolean) => void;
  editing: boolean;
  title?: string;
}) {
  const pressedRef = useRef(false);
  const [pressed, setPressed] = useState(false);

  useEffect(() => {
    if (!editing || !pressedRef.current) return;
    pressedRef.current = false;
    setPressed(false);
    onHold(false);
  }, [editing, onHold]);

  const press = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (editing) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Some browsers do not support pointer capture here.
    }
    if (pressedRef.current) return;
    pressedRef.current = true;
    setPressed(true);
    onHold(true);
  };

  const release = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (editing) return;
    event.preventDefault();
    event.stopPropagation();
    if (!pressedRef.current) return;
    pressedRef.current = false;
    setPressed(false);
    onHold(false);
  };

  return (
    <button
      type="button"
      className={`pad-btn${pressed ? " is-pressed" : ""}${className ? ` ${className}` : ""}`}
      onPointerDown={press}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={() => {
        if (!pressedRef.current) return;
        pressedRef.current = false;
        setPressed(false);
        onHold(false);
      }}
      onContextMenu={(event) => event.preventDefault()}
      title={title}
      tabIndex={editing ? -1 : 0}
    >
      {children}
    </button>
  );
}

function VirtualStick({
  label,
  hint,
  onChange,
  editing,
}: {
  label: string;
  hint: string;
  onChange: (x: number, y: number) => void;
  editing: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pointerRef = useRef<number | null>(null);
  const [knob, setKnob] = useState({ x: 0, y: 0 });

  useEffect(() => {
    if (!editing) return;
    pointerRef.current = null;
    setKnob({ x: 0, y: 0 });
  }, [editing]);

  const update = (clientX: number, clientY: number) => {
    const element = ref.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const radius = Math.max(12, Math.min(rect.width, rect.height) * 0.36);
    let x = (clientX - centerX) / radius;
    let y = (clientY - centerY) / radius;
    const length = Math.hypot(x, y);
    if (length > 1) {
      x /= length;
      y /= length;
    }
    if (Math.hypot(x, y) < 0.16) {
      x = 0;
      y = 0;
    }
    setKnob({ x, y });
    onChange(x, y);
  };

  const release = () => {
    pointerRef.current = null;
    setKnob({ x: 0, y: 0 });
    onChange(0, 0);
  };

  return (
    <div
      ref={ref}
      className="pad-stick"
      role="group"
      aria-label={label}
      onPointerDown={(event) => {
        if (editing) return;
        event.preventDefault();
        event.stopPropagation();
        pointerRef.current = event.pointerId;
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Ignore capture errors.
        }
        update(event.clientX, event.clientY);
      }}
      onPointerMove={(event) => {
        if (editing || pointerRef.current !== event.pointerId) return;
        event.preventDefault();
        event.stopPropagation();
        update(event.clientX, event.clientY);
      }}
      onPointerUp={(event) => {
        if (editing || pointerRef.current !== event.pointerId) return;
        event.preventDefault();
        event.stopPropagation();
        release();
      }}
      onPointerCancel={(event) => {
        if (editing || pointerRef.current !== event.pointerId) return;
        release();
      }}
      onLostPointerCapture={() => {
        if (pointerRef.current !== null) release();
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <span className="pad-stick__ring" aria-hidden="true" />
      <span className="pad-stick__hint" aria-hidden="true">
        {hint}
      </span>
      <span
        className="pad-stick__knob"
        aria-hidden="true"
        style={{
          transform: `translate(calc(-50% + ${knob.x * 62}%), calc(-50% + ${knob.y * 62}%))`,
        }}
      />
    </div>
  );
}

function MouseLookPad({
  editing,
  sendControl,
}: {
  editing: boolean;
  sendControl: (payload: Record<string, unknown>) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const gestureRef = useRef({
    pointerId: -1,
    lastX: 0,
    lastY: 0,
    startX: 0,
    startY: 0,
    startedAt: 0,
    moved: false,
  });
  const [active, setActive] = useState(false);

  const reset = () => {
    gestureRef.current.pointerId = -1;
    setActive(false);
  };

  const click = (button: number) => {
    sendControl({ t: "m", k: "md", b: button });
    sendControl({ t: "m", k: "mu", b: button });
  };

  return (
    <div
      ref={ref}
      className={`pad-mouse${active ? " is-active" : ""}`}
      role="group"
      aria-label="Mouse look pad"
      onPointerDown={(event) => {
        if (editing || event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const gesture = gestureRef.current;
        gesture.pointerId = event.pointerId;
        gesture.lastX = event.clientX;
        gesture.lastY = event.clientY;
        gesture.startX = event.clientX;
        gesture.startY = event.clientY;
        gesture.startedAt = performance.now();
        gesture.moved = false;
        setActive(true);
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Ignore capture errors.
        }
      }}
      onPointerMove={(event) => {
        if (editing) return;
        const gesture = gestureRef.current;
        if (gesture.pointerId !== event.pointerId) return;
        event.preventDefault();
        event.stopPropagation();
        const dx = event.clientX - gesture.lastX;
        const dy = event.clientY - gesture.lastY;
        gesture.lastX = event.clientX;
        gesture.lastY = event.clientY;
        if (
          Math.hypot(
            event.clientX - gesture.startX,
            event.clientY - gesture.startY,
          ) > 6
        ) {
          gesture.moved = true;
        }
        if (dx === 0 && dy === 0) return;
        const rect = ref.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return;
        sendControl({
          t: "m",
          k: "mr",
          dx: Number(((dx / rect.width) * 2).toFixed(4)),
          dy: Number(((dy / rect.height) * 2).toFixed(4)),
        });
      }}
      onPointerUp={(event) => {
        if (editing) return;
        const gesture = gestureRef.current;
        if (gesture.pointerId !== event.pointerId) return;
        event.preventDefault();
        event.stopPropagation();
        const wasTap =
          !gesture.moved && performance.now() - gesture.startedAt < 450;
        reset();
        if (wasTap) click(0);
      }}
      onPointerCancel={(event) => {
        if (gestureRef.current.pointerId !== event.pointerId) return;
        reset();
      }}
      onLostPointerCapture={() => {
        if (gestureRef.current.pointerId !== -1) reset();
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <span className="pad-mouse__ring" aria-hidden="true" />
      <span className="pad-mouse__hint" aria-hidden="true">
        <MousePointer2 size={13} />
        <span>Look</span>
      </span>
    </div>
  );
}

export function GamingControls({ sendControl, onClose }: GamingControlsProps) {
  const initialRef = useRef<GameProfile[] | null>(null);
  if (!initialRef.current) initialRef.current = loadProfiles();
  const [profiles, setProfiles] = useState<GameProfile[]>(initialRef.current);
  const [activeId, setActiveId] = useState<string>(() =>
    loadActiveProfileId(initialRef.current ?? []),
  );
  const [mode, setMode] = useState<PadMode>("xbox");
  const [barHidden, setBarHidden] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const layerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const pressedButtonsRef = useRef<Set<string>>(new Set());
  const pressedKeysRef = useRef<Set<number>>(new Set());
  const stickRef = useRef({
    left: { x: 0, y: 0 },
    right: { x: 0, y: 0 },
  });

  const activeProfile =
    profiles.find((profile) => profile.id === activeId) ?? profiles[0];

  useEffect(() => {
    storeActiveProfileId(activeProfile?.id ?? "");
  }, [activeProfile?.id]);

  const sendButton = useCallback(
    (id: string, down: boolean) => {
      const index = BUTTON_INDEX[id];
      if (index === undefined) return;
      if (down) {
        if (pressedButtonsRef.current.has(id)) return;
        pressedButtonsRef.current.add(id);
        sendControl({ t: "gp", k: "b", i: index, v: 1 });
      } else {
        if (!pressedButtonsRef.current.delete(id)) return;
        sendControl({ t: "gp", k: "b", i: index, v: 0 });
      }
    },
    [sendControl],
  );

  const sendKey = useCallback(
    (vk: number, down: boolean) => {
      if (!vk) return;
      if (down) {
        if (pressedKeysRef.current.has(vk)) return;
        pressedKeysRef.current.add(vk);
        sendControl({ t: "k", k: "kd", vk });
      } else {
        if (!pressedKeysRef.current.delete(vk)) return;
        sendControl({ t: "k", k: "ku", vk });
      }
    },
    [sendControl],
  );

  const sendStick = useCallback(
    (side: "left" | "right", x: number, y: number) => {
      const previous = stickRef.current[side];
      if (
        Math.abs(previous.x - x) < 0.025 &&
        Math.abs(previous.y - y) < 0.025
      ) {
        return;
      }
      stickRef.current[side] = { x, y };
      sendControl({
        t: "gp",
        k: "a",
        i: side === "left" ? 0 : 2,
        x: Number(x.toFixed(2)),
        y: Number(y.toFixed(2)),
      });
    },
    [sendControl],
  );

  const releaseEverything = useCallback(() => {
    for (const id of Array.from(pressedButtonsRef.current)) {
      pressedButtonsRef.current.delete(id);
      const index = BUTTON_INDEX[id];
      if (index !== undefined) {
        sendControl({ t: "gp", k: "b", i: index, v: 0 });
      }
    }
    for (const vk of Array.from(pressedKeysRef.current)) {
      pressedKeysRef.current.delete(vk);
      sendControl({ t: "k", k: "ku", vk });
    }
    for (const side of ["left", "right"] as const) {
      const previous = stickRef.current[side];
      if (previous.x !== 0 || previous.y !== 0) {
        stickRef.current[side] = { x: 0, y: 0 };
        sendControl({
          t: "gp",
          k: "a",
          i: side === "left" ? 0 : 2,
          x: 0,
          y: 0,
        });
      }
    }
    sendControl({ t: "gp", k: "release" });
  }, [sendControl]);

  useEffect(() => {
    return () => {
      releaseEverything();
    };
  }, [releaseEverything]);

  const updateActiveProfile = useCallback(
    (updater: (profile: GameProfile) => GameProfile) => {
      setProfiles((current) => {
        const next = current.map((profile) =>
          profile.id === activeProfile?.id
            ? { ...updater(profile), updatedAt: Date.now() }
            : profile,
        );
        saveProfiles(next);
        return next;
      });
    },
    [activeProfile?.id],
  );

  const updateBox = useCallback(
    (id: string, box: LayoutBox) => {
      if (!activeProfile) return;
      if (mode === "xbox") {
        const controlId = id as GamepadControlId;
        const constraints = GAMEPAD_CONSTRAINTS[controlId];
        if (!constraints) return;
        const next = clampBox(box, constraints.minW, constraints.minH);
        updateActiveProfile((profile) => ({
          ...profile,
          gamepad: { ...profile.gamepad, [controlId]: next },
        }));
      } else if (id === "mouse-look") {
        const next = clampBox(box, 0.1, 0.18);
        updateActiveProfile((profile) => ({ ...profile, mouse: next }));
      } else {
        const next = clampBox(box, 0.045, 0.075);
        updateActiveProfile((profile) => ({
          ...profile,
          keys: profile.keys.map((item) =>
            item.id === id ? { ...item, ...next } : item,
          ),
        }));
      }
    },
    [activeProfile, mode, updateActiveProfile],
  );

  const startDrag = (
    event: ReactPointerEvent<HTMLElement>,
    id: string,
    box: LayoutBox,
    action: "move" | "resize",
  ) => {
    if (!editing) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignore capture errors.
    }
    setSelectedId(id);
    dragRef.current = {
      id,
      action,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      box: { ...box },
    };
  };

  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!editing || !drag || drag.pointerId !== event.pointerId) return;
    const rect = layerRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const dx = (event.clientX - drag.startX) / rect.width;
    const dy = (event.clientY - drag.startY) / rect.height;
    if (drag.action === "move") {
      updateBox(drag.id, {
        ...drag.box,
        x: drag.box.x + dx,
        y: drag.box.y + dy,
      });
      return;
    }
    const minW = mode === "keyboard" ? 0.045 : 0.03;
    const minH = mode === "keyboard" ? 0.075 : 0.045;
    const nextW = Math.max(minW, drag.box.w + dx);
    const nextH = Math.max(minH, drag.box.h + dy);
    updateBox(drag.id, {
      x: drag.box.x + (nextW - drag.box.w) / 2,
      y: drag.box.y + (nextH - drag.box.h) / 2,
      w: nextW,
      h: nextH,
    });
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
    }
  };

  const changeMode = (next: PadMode) => {
    if (next === mode) return;
    releaseEverything();
    dragRef.current = null;
    setMode(next);
    setSelectedId(null);
  };

  const toggleEditing = () => {
    releaseEverything();
    dragRef.current = null;
    setEditing((current) => !current);
    setEditorOpen(false);
    setSelectedId(null);
  };

  const selectProfile = (id: string) => {
    releaseEverything();
    dragRef.current = null;
    setActiveId(id);
    storeActiveProfileId(id);
    setSelectedId(null);
  };

  const handleClose = () => {
    releaseEverything();
    onClose();
  };

  const duplicateProfile = () => {
    if (!activeProfile) return;
    const copy = cloneProfile(activeProfile, `${activeProfile.name} copy`);
    const next = [...profiles, copy];
    setProfiles(next);
    saveProfiles(next);
    setActiveId(copy.id);
    storeActiveProfileId(copy.id);
    setSelectedId(null);
    setEditing(true);
  };

  const deleteProfile = () => {
    if (!activeProfile || profiles.length <= 1) return;
    const next = profiles.filter((profile) => profile.id !== activeProfile.id);
    const nextActive = next[0];
    setProfiles(next);
    saveProfiles(next);
    setActiveId(nextActive.id);
    storeActiveProfileId(nextActive.id);
    setSelectedId(null);
  };

  const addKey = () => {
    if (!activeProfile) return;
    const used = new Set(activeProfile.keys.map((item) => item.key));
    const option = KEY_OPTIONS.find((item) => !used.has(item.key)) ?? KEY_OPTIONS[0];
    const binding = makeKeyBinding(option.key, {
      x: 0.5,
      y: 0.5,
      w: 0.09,
      h: 0.13,
    });
    updateActiveProfile((profile) => ({
      ...profile,
      keys: [...profile.keys, binding],
    }));
    setSelectedId(binding.id);
  };

  const removeKey = () => {
    if (!activeProfile || !selectedId) return;
    const target = selectedId;
    updateActiveProfile((profile) => ({
      ...profile,
      keys: profile.keys.filter((item) => item.id !== target),
    }));
    setSelectedId(null);
  };

  const changeKey = (id: string, key: string) => {
    updateActiveProfile((profile) => ({
      ...profile,
      keys: profile.keys.map((item) =>
        item.id === id ? { ...item, key } : item,
      ),
    }));
  };

  const selectedKey: KeyBinding | undefined =
    mode === "keyboard"
      ? activeProfile?.keys.find((item) => item.id === selectedId)
      : undefined;
  const selectedBox: LayoutBox | undefined =
    mode === "keyboard"
      ? selectedId === "mouse-look"
        ? activeProfile?.mouse ?? DEFAULT_MOUSE_LAYOUT
        : selectedKey
      : selectedId && activeProfile
        ? activeProfile.gamepad[selectedId as GamepadControlId]
        : undefined;
  const selectedLabel =
    mode === "keyboard"
      ? selectedId === "mouse-look"
        ? "Mouse look pad"
        : selectedKey
          ? `Key ${keyOption(selectedKey.key).label}`
          : "Key"
      : selectedId
        ? GAMEPAD_CONSTRAINTS[selectedId as GamepadControlId]?.label ?? "Control"
        : "Control";

  const handleLayerPointer = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.target !== event.currentTarget) return;
    setSelectedId(null);
  };

  return (
    <div className="gaming">
      {barHidden ? (
        <button
          type="button"
          className="pad-bar-reveal"
          onClick={() => setBarHidden(false)}
          aria-label="Show gaming controls bar"
          title="Show gaming controls bar"
        >
          <ChevronDown size={17} />
        </button>
      ) : (
      <div className="pad-bar" onPointerDown={(event) => event.stopPropagation()}>
        <div className="pad-tabs" role="tablist" aria-label="Gaming controls">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "xbox"}
            className={mode === "xbox" ? "is-active" : ""}
            onClick={() => changeMode("xbox")}
          >
            <Gamepad2 size={14} />
            <span>Xbox</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "keyboard"}
            className={mode === "keyboard" ? "is-active" : ""}
            onClick={() => changeMode("keyboard")}
          >
            <Keyboard size={14} />
            <span>Keys</span>
          </button>
        </div>

        <select
          className="pad-profile"
          value={activeProfile?.id ?? ""}
          onChange={(event) => selectProfile(event.target.value)}
          aria-label="Layout profile"
          title="Layout profile"
        >
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </select>

        <button
          type="button"
          className={`pad-chip${editing ? " is-active" : ""}`}
          onClick={toggleEditing}
          aria-pressed={editing}
          title={editing ? "Finish editing layout" : "Edit layout"}
        >
          {editing ? <Check size={13} /> : <Pencil size={13} />}
          <span>{editing ? "Done" : "Edit"}</span>
        </button>

        {editing ? (
          <button
            type="button"
            className={`pad-chip${editorOpen ? " is-active" : ""}`}
            onClick={() => setEditorOpen((current) => !current)}
            aria-expanded={editorOpen}
            aria-label="Layout options"
            title="Layout options"
          >
            {editorOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
            <span>Options</span>
          </button>
        ) : null}

        <button
          type="button"
          className="pad-chip pad-chip--close"
          onClick={() => setBarHidden(true)}
          aria-label="Hide gaming controls bar"
          title="Hide gaming controls bar"
        >
          <ChevronUp size={15} />
        </button>

        <button
          type="button"
          className="pad-chip pad-chip--close"
          onClick={handleClose}
          aria-label="Close gaming controls"
          title="Close gaming controls"
        >
          <X size={15} />
        </button>
      </div>
      )}

      <div className="gaming__rotate" role="note">
        <Smartphone size={28} />
        <strong>Turn your phone sideways</strong>
        <span>Gaming controls fit best in landscape.</span>
      </div>

      <div
        ref={layerRef}
        className={`gaming__layer${editing ? " is-editing" : ""}`}
        onPointerDown={handleLayerPointer}
      >
        {activeProfile && mode === "xbox"
          ? GAMEPAD_CONTROL_IDS.map((controlId) => {
              const box = activeProfile.gamepad[controlId];
              const isSelected = editing && selectedId === controlId;
              let content: ReactNode;
              if (controlId === "leftStick") {
                content = (
                  <VirtualStick
                    label="Left stick"
                    hint="Move"
                    editing={editing}
                    onChange={(x, y) => sendStick("left", x, y)}
                  />
                );
              } else if (controlId === "rightStick") {
                content = (
                  <VirtualStick
                    label="Right stick"
                    hint="Look"
                    editing={editing}
                    onChange={(x, y) => sendStick("right", x, y)}
                  />
                );
              } else if (controlId === "dpad") {
                content = (
                  <div className="pad-dpad" role="group" aria-label="D-pad">
                    <HoldButton
                      className="pad-dpad__btn pad-dpad__btn--up"
                      editing={editing}
                      onHold={(down) => sendButton("dpad-up", down)}
                      title="D-pad up"
                    >
                      <ChevronUp size={18} />
                    </HoldButton>
                    <HoldButton
                      className="pad-dpad__btn pad-dpad__btn--left"
                      editing={editing}
                      onHold={(down) => sendButton("dpad-left", down)}
                      title="D-pad left"
                    >
                      <ChevronLeft size={18} />
                    </HoldButton>
                    <span className="pad-dpad__center" aria-hidden="true" />
                    <HoldButton
                      className="pad-dpad__btn pad-dpad__btn--right"
                      editing={editing}
                      onHold={(down) => sendButton("dpad-right", down)}
                      title="D-pad right"
                    >
                      <ChevronRight size={18} />
                    </HoldButton>
                    <HoldButton
                      className="pad-dpad__btn pad-dpad__btn--down"
                      editing={editing}
                      onHold={(down) => sendButton("dpad-down", down)}
                      title="D-pad down"
                    >
                      <ChevronDown size={18} />
                    </HoldButton>
                  </div>
                );
              } else if (
                controlId === "A" ||
                controlId === "B" ||
                controlId === "X" ||
                controlId === "Y"
              ) {
                content = (
                  <HoldButton
                    className={`pad-face pad-face--${controlId.toLowerCase()}`}
                    editing={editing}
                    onHold={(down) => sendButton(controlId, down)}
                    title={`${controlId} button`}
                  >
                    {controlId}
                  </HoldButton>
                );
              } else {
                const labels: Record<string, string> = {
                  LB: "LB",
                  RB: "RB",
                  LT: "LT",
                  RT: "RT",
                  back: "View",
                  start: "Menu",
                };
                content = (
                  <HoldButton
                    className={`pad-shoulder pad-shoulder--${controlId.toLowerCase()}`}
                    editing={editing}
                    onHold={(down) => sendButton(controlId, down)}
                    title={GAMEPAD_CONSTRAINTS[controlId].label}
                  >
                    {labels[controlId]}
                  </HoldButton>
                );
              }

              return (
                <div
                  key={controlId}
                  className={`pad-control pad-control--${controlId}${isSelected ? " is-selected" : ""}${editing ? " is-editable" : ""}`}
                  style={boxStyle(box)}
                  onPointerDown={(event) =>
                    startDrag(event, controlId, box, "move")
                  }
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                >
                  {content}
                  {isSelected ? (
                    <span
                      className="pad-resize"
                      aria-hidden="true"
                      onPointerDown={(event) =>
                        startDrag(event, controlId, box, "resize")
                      }
                      onPointerMove={moveDrag}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                    />
                  ) : null}
                </div>
              );
            })
          : null}

        {activeProfile && mode === "keyboard" ? (
          <div
            key="mouse-look"
            className={`pad-control pad-control--mouse${editing && selectedId === "mouse-look" ? " is-selected" : ""}${editing ? " is-editable" : ""}`}
            style={boxStyle(activeProfile.mouse)}
            onPointerDown={(event) =>
              startDrag(event, "mouse-look", activeProfile.mouse, "move")
            }
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <MouseLookPad editing={editing} sendControl={sendControl} />
            {editing && selectedId === "mouse-look" ? (
              <span
                className="pad-resize"
                aria-hidden="true"
                onPointerDown={(event) =>
                  startDrag(
                    event,
                    "mouse-look",
                    activeProfile.mouse,
                    "resize",
                  )
                }
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              />
            ) : null}
          </div>
        ) : null}

        {activeProfile && mode === "keyboard"
          ? activeProfile.keys.map((item) => {
              const option = keyOption(item.key);
              const isSelected = editing && selectedId === item.id;
              return (
                <div
                  key={item.id}
                  className={`pad-control pad-control--key${isSelected ? " is-selected" : ""}${editing ? " is-editable" : ""}`}
                  style={boxStyle(item)}
                  onPointerDown={(event) =>
                    startDrag(event, item.id, item, "move")
                  }
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                >
                  <HoldButton
                    className={`pad-key${option.label.length > 2 ? " pad-key--wide" : ""}`}
                    editing={editing}
                    onHold={(down) => sendKey(option.vk, down)}
                    title={`Key ${option.label}`}
                  >
                    {option.label}
                  </HoldButton>
                  {isSelected ? (
                    <span
                      className="pad-resize"
                      aria-hidden="true"
                      onPointerDown={(event) =>
                        startDrag(event, item.id, item, "resize")
                      }
                      onPointerMove={moveDrag}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                    />
                  ) : null}
                </div>
              );
            })
          : null}
      </div>

      {editing && editorOpen && activeProfile ? (
        <div
          className="pad-editor"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="pad-editor__row">
            <label className="pad-editor__field">
              <span>Layout name</span>
              <input
                type="text"
                value={activeProfile.name}
                maxLength={28}
                onChange={(event) => {
                  const name = event.target.value;
                  updateActiveProfile((profile) => ({ ...profile, name }));
                }}
                aria-label="Layout name"
              />
            </label>
            <div className="pad-editor__actions">
              <button
                type="button"
                className="pad-chip"
                onClick={duplicateProfile}
              >
                <Copy size={13} />
                <span>Duplicate</span>
              </button>
              <button
                type="button"
                className="pad-chip pad-chip--danger"
                onClick={deleteProfile}
                disabled={profiles.length <= 1}
              >
                <Trash2 size={13} />
                <span>Delete</span>
              </button>
              <button
                type="button"
                className="pad-chip pad-chip--close"
                onClick={() => setEditorOpen(false)}
                aria-label="Close layout options"
                title="Close layout options"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          {selectedBox && selectedId ? (
            <div className="pad-editor__row pad-editor__row--selected">
              <strong className="pad-editor__selected">{selectedLabel}</strong>
              {mode === "keyboard" && selectedKey ? (
                <>
                  <label className="pad-editor__field pad-editor__field--key">
                    <span>Key</span>
                    <select
                      value={selectedKey.key}
                      onChange={(event) =>
                        changeKey(selectedKey.id, event.target.value)
                      }
                      aria-label="Bound key"
                    >
                      {KEY_OPTIONS.map((option) => (
                        <option key={option.key} value={option.key}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="pad-chip pad-chip--danger"
                    onClick={removeKey}
                  >
                    <Trash2 size={13} />
                    <span>Remove</span>
                  </button>
                </>
              ) : null}
              <label className="pad-editor__range">
                <span>Width</span>
                <input
                  type="range"
                  min="4"
                  max="45"
                  value={Math.round(selectedBox.w * 100)}
                  onChange={(event) =>
                    updateBox(selectedId, {
                      ...selectedBox,
                      w: Number(event.target.value) / 100,
                    })
                  }
                  aria-label="Control width"
                />
              </label>
              <label className="pad-editor__range">
                <span>Height</span>
                <input
                  type="range"
                  min="6"
                  max="50"
                  value={Math.round(selectedBox.h * 100)}
                  onChange={(event) =>
                    updateBox(selectedId, {
                      ...selectedBox,
                      h: Number(event.target.value) / 100,
                    })
                  }
                  aria-label="Control height"
                />
              </label>
            </div>
          ) : (
            <p className="pad-editor__hint">
              Tap a control to select it. Drag it to move it. Drag the blue
              corner dot to resize it.
            </p>
          )}

          <div className="pad-editor__row pad-editor__row--foot">
            {mode === "keyboard" ? (
              <button
                type="button"
                className="pad-chip pad-chip--primary"
                onClick={addKey}
              >
                <Plus size={14} />
                <span>Add key</span>
              </button>
            ) : null}
            <p className="pad-editor__hint">
              Changes save automatically to “{activeProfile.name}”.
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
