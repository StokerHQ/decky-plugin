import { ButtonItem, Field, PanelSection, PanelSectionRow } from "@decky/ui";
import encodeQR from "qr";
import { useEffect, useState } from "react";

import { invoke, onEvent } from "./bridge";

/**
 * The launcher's `deviceLink` topic. While pending, `frame` is the code to show now - it changes every half second
 * and only the launcher holds what makes it, so a photo of one is worth nothing (steam-deck.md §3).
 */
interface DeviceLink {
  state: "idle" | "pending" | "claimed" | "approved" | "denied" | "expired" | "burned" | "failed";
  frame?: string;
  approverName?: string;
  personaName?: string;
  error?: string;
}

/** What the panel says for each state but the one that shows a code. */
function describe(link: DeviceLink): string {
  switch (link.state) {
    case "claimed": return `Approve on your phone${link.approverName ? ` (${link.approverName})` : ""}.`;
    case "approved": return `Signed in as ${link.personaName ?? link.approverName ?? "you"}.`;
    case "denied": return "Refused on the phone.";
    case "expired": return "The code ran out. Show a new one.";
    case "burned": return "A second phone scanned it, so it was ended. Show a new one.";
    default: return link.error ?? "Signing in failed. Show a new one.";
  }
}

/**
 * Signing in with the phone: the Stoker app scans this changing code (Account → Sign in a device), shows which device
 * is asking, and the player approves it there. The Deck is then signed in as them.
 */
export function PhoneSignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [link, setLink] = useState<DeviceLink>({ state: "idle" });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => onEvent((event, _seq, data) => {
    if (event !== "deviceLink") return;
    const next = data as DeviceLink;
    setLink(next);
    if (next.state === "approved") onSignedIn();
  }), [onSignedIn]);

  // A code left showing when the panel closes is ended with it.
  useEffect(() => () => void invoke("cancelDeviceLink").catch(() => undefined), []);

  const start = async () => {
    setError(null);
    const answer = await invoke<{ ok: boolean; error?: string }>("beginDeviceLink", { deviceName: "Steam Deck" }).catch((e: Error) => ({ ok: false, error: e.message }));
    if (!answer.ok) setError(answer.error ?? "The server would not start a sign-in.");
  };

  const showing = link.state === "pending" && link.frame;

  return (
    <PanelSection title="Sign in with your phone">
      {showing ? (
        <>
          <PanelSectionRow>
            <div style={{ display: "flex", justifyContent: "center", width: "100%" }}>
              <img
                src={encodeQR(link.frame!, "data-url", { ecc: "low", border: 2, scale: 6 })}
                style={{ width: "100%", maxWidth: 260, imageRendering: "pixelated", background: "#fff" }}
              />
            </div>
          </PanelSectionRow>
          <PanelSectionRow>
            <Field description="In the Stoker app on your phone: Account → Sign in a device. Hold it on the code until it is read." />
          </PanelSectionRow>
          <PanelSectionRow><ButtonItem layout="below" onClick={() => invoke("cancelDeviceLink")}>Cancel</ButtonItem></PanelSectionRow>
        </>
      ) : (
        <>
          {(link.state !== "idle" || error) && <PanelSectionRow><Field description={error ?? describe(link)} /></PanelSectionRow>}
          {link.state === "claimed" ? (
            <PanelSectionRow><ButtonItem layout="below" onClick={() => invoke("cancelDeviceLink")}>Cancel</ButtonItem></PanelSectionRow>
          ) : link.state !== "approved" && (
            <PanelSectionRow><ButtonItem layout="below" onClick={start}>Show a sign-in code</ButtonItem></PanelSectionRow>
          )}
        </>
      )}
    </PanelSection>
  );
}
