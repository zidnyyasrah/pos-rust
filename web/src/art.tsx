import { Match, Show, Switch } from "solid-js";
import type { Product } from "./pos.ts";

/** The product photo, or a stand-in drawing until there is one. */
export function Art(props: { p: Product }) {
  const c = () => props.p.color;
  const s = () => props.p.shape;
  const label = (y: number, w: number, fill = "#fff") => (
    <text x="50" y={y} text-anchor="middle" font-size="9" font-weight="700" fill={fill}
      textLength={props.p.label.length * 6.2 > w ? w : undefined} lengthAdjust="spacingAndGlyphs">
      {props.p.label}
    </text>
  );
  return (
    <Show when={!props.p.photo} fallback={<img src={`/api/products/${props.p.id}/photo?v=${props.p.photo}`} alt="" loading="lazy" />}>
    <svg viewBox="0 0 100 80" aria-hidden="true">
      <ellipse cx="50" cy="73" rx="30" ry="3" fill="#000" opacity=".08" />
      <Switch>
        <Match when={s() === "sack"}>
          <path d="M30 13h40l3 59H27z" fill="#fbf8f0" stroke="#ddd5c2" />
          <path d="M30 13h40l-2-7H32z" fill="#eee7d6" stroke="#ddd5c2" />
          <path d="M28.5 32h43l1.5 26H27z" fill={c()} />
          {label(48, 38)}
        </Match>
        <Match when={s() === "pouch" || s() === "sachet"}>
          <g transform={s() === "sachet" ? "translate(12 15) scale(.76)" : ""}>
            <path d="M28 8h44l-2 7 3 50-2 8H29l-2-8 3-50z" fill={c()} />
            <path d="M28 8h44l-1 5H29zM27.5 67h45l-1.5 6H29z" fill="#000" opacity=".16" />
            <path d="M33 18h4l-2 46h-4z" fill="#fff" opacity=".28" />
            <rect x="34" y="31" width="33" height="17" rx="1.5" fill="#fff" />
            {label(43, 29, "#333")}
          </g>
        </Match>
        <Match when={s() === "box"}>
          <path d="M16 28l60-0 9-10H26z" fill={c()} />
          <path d="M16 28l60-0 9-10H26z" fill="#fff" opacity=".3" />
          <path d="M76 28l9-10v42l-9 12z" fill={c()} />
          <path d="M76 28l9-10v42l-9 12z" fill="#000" opacity=".22" />
          <rect x="16" y="28" width="60" height="44" fill={c()} />
          <rect x="16" y="58" width="60" height="7" fill="#fff" opacity=".85" />
          <g transform="translate(-4 0)">{label(48, 50)}</g>
        </Match>
        <Match when={s() === "bottle" || s() === "dropper"}>
          <g transform={s() === "dropper" ? "translate(15 22) scale(.7)" : ""}>
            <rect x="43" y="3" width="14" height="9" rx="1.5" fill="#c8392f" />
            <path d="M44 12h12v7c0 5 10 6 10 15v34q0 5-5 5H39q-5 0-5-5V34c0-9 10-10 10-15z" fill={c()} />
            <path d="M38 34c0-5 5-8 7-11v46h-4q-3 0-3-4z" fill="#fff" opacity=".22" />
            <rect x="34" y="38" width="32" height="20" fill="#fff" />
            {label(51, 28, "#333")}
          </g>
        </Match>
        <Match when={s() === "jar"}>
          <rect x="31" y="10" width="38" height="11" rx="2" fill="#5b646b" />
          <path d="M33 21h34q5 3 5 8v38q0 6-6 6H34q-6 0-6-6V29q0-5 5-8z" fill={c()} />
          <path d="M33 26h4v43h-3q-2-1-2-4z" fill="#fff" opacity=".3" />
          <rect x="28" y="36" width="44" height="21" fill="#fff" />
          {label(50, 38, "#333")}
        </Match>
        <Match when={s() === "can"}>
          <path d="M29 17v50q21 11 42 0V17z" fill={c()} />
          <path d="M29 32q21 9 42 0v20q-21 9-42 0z" fill="#fff" />
          <ellipse cx="50" cy="17" rx="21" ry="6" fill="#d5d9dc" stroke="#aeb5ba" />
          {label(49, 36, "#333")}
        </Match>
        <Match when={s() === "heap"}>
          <path d="M18 50q9-24 32-33 23 9 32 33z" fill={c()} />
          <path d="M50 17q23 9 32 33H58q2-20-8-33z" fill="#000" opacity=".1" />
          <g fill="#000" opacity=".16">
            <circle cx="40" cy="33" r="1.5" /><circle cx="33" cy="43" r="1.5" /><circle cx="48" cy="26" r="1.5" />
            <circle cx="47" cy="41" r="1.5" /><circle cx="59" cy="35" r="1.5" /><circle cx="67" cy="44" r="1.5" />
          </g>
          <path d="M12 48h76q-3 24-26 24H38Q15 72 12 48z" fill="#fff" stroke="#d3d3d3" />
          <path d="M14 55h72" stroke={c()} stroke-width="2.5" />
        </Match>
        <Match when={s() === "cups"}>
          <path d="M27 24h46l-7 48H34z" fill={c()} />
          <path d="M35 24l3 48M43 24l2 48M50 24v48M57 24l-2 48M65 24l-3 48" stroke="#fff" opacity=".5" />
          <ellipse cx="50" cy="24" rx="23" ry="5" fill="#fff" stroke={c()} stroke-width="2" />
        </Match>
        <Match when={s() === "roll"}>
          <path d="M22 30h52v26q0 10 12 14H36q-14-4-14-14z" fill="#f3e4c8" stroke={c()} />
          <rect x="22" y="20" width="56" height="20" rx="10" fill={c()} />
          <ellipse cx="74" cy="30" rx="6" ry="10" fill="#f3e4c8" /><ellipse cx="74" cy="30" rx="2.5" ry="4.5" fill="#8d6a3a" />
        </Match>
        <Match when={s() === "carton"}>
          <path d="M14 34l36 12v28L14 60z" fill={c()} />
          <path d="M86 34L50 46v28l36-14z" fill={c()} /><path d="M86 34L50 46v28l36-14z" fill="#000" opacity=".14" />
          <path d="M50 20l36 14-36 12-36-12z" fill={c()} /><path d="M50 20l36 14-36 12-36-12z" fill="#fff" opacity=".35" />
        </Match>
      </Switch>
    </svg>
    </Show>
  );
}
