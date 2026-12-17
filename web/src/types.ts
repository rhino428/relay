export type ScreenSize = {
  width: number;
  height: number;
};

export type Device = {
  id: string;
  name: string;
  os: string;
  hostname: string;
  version: string;
  cpu: string;
  gpu: string;
  cores: number;
  memoryGb: number;
  screen: ScreenSize;
  stream: ScreenSize & { fps: number };
  online: boolean;
  busy: boolean;
};

export type ConnectionStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "unauthorized"
  | "rejected"
  | "offline";

export type SignalData =
  | { type: "offer"; sdp: string }
  | { type: "answer"; sdp: string }
  | { type: "bye"; reason?: string }
  | { type: string; [key: string]: unknown };

export type IceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

export type SignalListener = (from: string, data: SignalData) => void;
