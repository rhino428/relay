import { Terminal } from "lucide-react";
import { CopyButton } from "./CopyButton";

const INSTALL_COMMAND = "cd agent\npip install -r requirements.txt";

type SetupPanelProps = {
  serverUrl: string;
  extraArgs?: string;
};

export function SetupPanel({ serverUrl, extraArgs = "" }: SetupPanelProps) {
  const runCommand = `python agent.py --server ${serverUrl}${extraArgs}`;

  return (
    <section className="setup" aria-labelledby="setup-title">
      <div className="setup__steps">
        <p className="mono-label">First-time setup</p>
        <h3 className="setup__title" id="setup-title">
          Bring your PC online
        </h3>
        <p className="setup__lede">
          Run Relay Agent on the host computer. It shows a pairing code in its
          window. Enter that code in the Pair a home PC panel below to control
          it.
        </p>

        <ol className="steps">
          <li className="step">
            <span className="step__num">1</span>
            <div className="step__content">
              <h4 className="step__title">Run Relay Agent on the host PC</h4>
              <p className="step__text">
                On Windows, open <code>release\Relay-Agent.exe</code>. From
                source, install the Python requirements (Python 3.10 or newer)
                and run the agent.
              </p>
              <div className="code-block">
                <code>{INSTALL_COMMAND}</code>
                <CopyButton text={INSTALL_COMMAND} label="Copy" />
              </div>
            </div>
          </li>

          <li className="step">
            <span className="step__num">2</span>
            <div className="step__content">
              <h4 className="step__title">Start it and find the pairing code</h4>
              <p className="step__text">
                The agent connects with the relay key and shows a pairing code.
                Use N + Enter in its window for a new code, or S + Enter to stop
                the current browser session.
              </p>
              <div className="code-block">
                <code>{runCommand}</code>
                <CopyButton text={runCommand} label="Copy" />
              </div>
            </div>
          </li>

          <li className="step">
            <span className="step__num">3</span>
            <div className="step__content">
              <h4 className="step__title">Pair it from this page</h4>
              <p className="step__text">
                Sign in with your personal access code, enter the pairing code
                in the Pair a home PC panel, then press Connect.
              </p>
            </div>
          </li>
        </ol>
      </div>

      <div className="setup__terminal">
        <div className="terminal__bar">
          <span className="terminal__dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="terminal__title">relay-agent — example session</span>
          <Terminal size={14} className="terminal__icon" />
        </div>

        <div className="terminal__body" aria-hidden="true">
          <div>
            <span className="t-prompt">$</span>{" "}
            <span className="t-cmd">
              python agent.py --server {serverUrl}
              {extraArgs}
            </span>
          </div>
          <div>
            <span className="t-dim">Relay key:</span>{" "}
            <span className="t-dim">••••••••</span>
          </div>
          <div className="t-gap">
            <span className="t-label">[relay]</span> Relay agent v0.1.0
          </div>
          <div>
            <span className="t-label">[relay]</span> Device&nbsp;&nbsp; STUDIO-PC
          </div>
          <div>
            <span className="t-label">[relay]</span> System&nbsp;&nbsp; Windows 11
            &nbsp;|&nbsp; 16 cores &nbsp;|&nbsp; 32 GB RAM
          </div>
          <div>
            <span className="t-label">[relay]</span> GPU&nbsp;&nbsp;&nbsp;&nbsp;
            NVIDIA GeForce RTX 4080
          </div>
          <div>
            <span className="t-label">[relay]</span> Screen&nbsp;&nbsp; 2560x1440
            -&gt; 1920x1080 @ 60 fps
          </div>
          <div>
            <span className="t-label">[relay]</span> Connected to relay. PC is
            online.
          </div>
          <div>
            <span className="t-label">[relay]</span> Pairing code&nbsp; ABCD-2345
          </div>
          <div>
            <span className="t-label">[relay]</span> Enter this code on the Relay
            website to pair this PC.
          </div>
          <div>
            <span className="t-label">[relay]</span> Waiting for a browser to
            connect.
            <span className="t-caret" />
          </div>
        </div>

        <div className="terminal__foot">
          <span className="pulse-dot" />
          <span>This page updates when your PC comes online</span>
        </div>
      </div>
    </section>
  );
}
