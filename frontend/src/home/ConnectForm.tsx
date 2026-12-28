import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, Loader2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { homeApi } from "@/api/home";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

/**
 * Connecting a Home Assistant: its address and a token, tried before they
 * are kept. The token is typed here and sent, and kept nowhere on the page;
 * the server seals it and never gives it back.
 */
export function ConnectForm({
  address: known = "",
  verb,
  onSend,
  onCancel,
}: {
  /** Where it is now, when it's being changed. */
  address?: string;
  verb: string;
  /** Throws if it doesn't work; what it says is shown. */
  onSend: (body: { address: string; token: string }) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const id = useId();
  const [address, setAddress] = useState(known);
  const [token, setToken] = useState("");
  const [how, setHow] = useState(false);
  const { data: near = true } = useQuery({ queryKey: ["home", "near"], queryFn: homeApi.near, staleTime: 5 * 60_000 });
  // What went wrong is said under the fields, so not in a toast as well.
  const send = useMutation({ mutationFn: () => onSend({ address: address.trim(), token: token.trim() }), onSuccess: () => setToken(""), meta: { silent: true } });
  // On a small screen what went wrong would be below the edge.
  const end = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (send.isError) end.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [send.isError, send.failureReason]);
  const ready = address.trim() !== "" && token.trim() !== "";
  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !send.isPending) send.mutate();
      }}
    >
      <div>
        <label htmlFor={`${id}a`} className="mb-1.5 block text-[14px] font-medium">Its address</label>
        <input id={`${id}a`} className="hm-field" type="text" inputMode="url" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={300} placeholder={near ? "http://192.168.1.20:8123" : "https://home.example.com"} value={address} onChange={(e) => setAddress(e.target.value)} />
        <p className="hm-muted mt-1.5 text-[13px]">{near ? "What you type to open Home Assistant. One in another home needs its https:// address." : "The https:// address that opens it from anywhere."}</p>
      </div>
      <div>
        <div className="mb-1.5 flex items-center justify-between gap-3">
          <label htmlFor={`${id}t`} className="text-[14px] font-medium">An access token</label>
          <button type="button" className="hm-link !my-[-12px]" aria-expanded={how} aria-controls={`${id}h`} onClick={() => setHow(!how)}>
            How to make one<ChevronDown className={cn("h-4 w-4 transition-transform", how && "rotate-180")} aria-hidden />
          </button>
        </div>
        <input id={`${id}t`} className="hm-field hm-secret" type="text" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={4000} placeholder="Paste it here" value={token} onChange={(e) => setToken(e.target.value)} data-1p-ignore data-lpignore="true" />
        <div id={`${id}h`} hidden={!how}>
          <ol className="hm-steps">
            <li>In Home Assistant, tap your name at the bottom left.</li>
            <li>Open the <b>Security</b> tab and scroll to the end, to <b>Long-lived access tokens</b>.</li>
            <li>Make a new one and call it Promptly.</li>
            <li>Copy it straight away (it's shown once) and paste it here.</li>
          </ol>
        </div>
        <p className="hm-muted mt-1.5 text-[13px]">Safest: make a separate Home Assistant user for Promptly, one that isn't an administrator, and use its token.</p>
      </div>
      {send.isError && <p role="alert" className="hm-wrong">{apiErrorMessage(send.error, "Couldn't connect. Try again.")}</p>}
      <div ref={end} className="flex scroll-mb-6 gap-2">
        {onCancel && <button type="button" className="hm-btn hm-grow" onClick={onCancel}>Cancel</button>}
        <button type="submit" className={cn("hm-btn go", onCancel ? "hm-grow" : "wide")} disabled={!ready || send.isPending}>
          {send.isPending && <Loader2 className="h-[18px] w-[18px] animate-spin" aria-hidden />}{send.isPending ? "Trying it" : verb}
        </button>
      </div>
    </form>
  );
}
