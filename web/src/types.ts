export type ScreenSize = {
  width: number;
  height: number;
};

export type ThemeId =
  | "sky"
  | "midnight"
  | "forest"
  | "sunset"
  | "ocean"
  | "rose"
  | "grape"
  | "sand";

export type UserInfo = {
  id: string;
  username: string;
  displayName: string;
  role: "owner" | "member";
  accessCode: string;
  theme: ThemeId;
  testingMode: boolean;
  canUseTestingMode: boolean;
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
  permission?: "owner" | "control" | "view";
  ntfyTopic?: string | null;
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

export type DownloadFile = {
  name: string;
  size: number;
};

export type SignalListener = (from: string, data: SignalData) => void;
