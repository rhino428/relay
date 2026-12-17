import { Terminal } from "lucide-react";

export function SetupPanel() {
  return (
    <section className="setup" aria-labelledby="setup-title">
      <div className="setup__steps">
        <p className="mono-label">First-time setup</p>
        <h3 className="setup__title" id="setup-title">
          Bring your PC online
        </h3>
        <p className="setup__lede">
          Run Start-Host.bat on the PC you want to control. It connects
          automatically and shows a pairing code in its window.
        </p>

        <ol className="steps">
          <li className="step">
            <span className="step__num">1</span>
            <div className="step__content">
              <h4 className="step__title">Open the Relay-Host folder on the host PC</h4>
              <p className="step__text">
                Open Downloads on this page and get Relay-Share.zip, or use the
                Relay-Host files in your Relay folder. Start-Host.bat, Relay
                Agent, and the server address must stay together in one folder.
              </p>
            </div>
          </li>

          <li className="step">
            <span className="step__num">2</span>
            <div className="step__content">
              <h4 className="step__title">Double-click Start-Host.bat</h4>
              <p className="step__text">
                The first time, type your personal access code from the relay
                owner. Relay saves it for next time. The PC goes online on its
                own and the window shows a pairing code. Keep it open. No
                Python or commands are needed.
              </p>
            </div>
          </li>

          <li className="step">
            <span className="step__num">3</span>
            <div className="step__content">
              <h4 className="step__title">Pair it from this page</h4>
              <p className="step__text">
                Type the pairing code in the Pair a home PC panel below, press
                Pair PC, then press Connect.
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
          <span className="terminal__title">Relay Host — example window</span>
          <Terminal size={14} className="terminal__icon" />
        </div>

        <div className="terminal__body" aria-hidden="true">
          <div>
            <span className="t-prompt">C:\Relay-Host&gt;</span>{" "}
            <span className="t-cmd">Start-Host.bat</span>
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
