import "./style.css";
import {
  applyRealtimeChange,
  fighterColorForRank,
  formatScoreLabel,
  normalizeHandle,
  sortEntries,
  type LeaderboardEntry
} from "./lib/leaderboard";
import {
  fetchLeaderboardEntries,
  isSupabaseConfigured,
  subscribeLeaderboard
} from "./lib/supabase";

const SESSION_STORAGE_KEY = "comment_arena_gate_session";
const GATE_ROUTE = "/arena-gate";
const FUNCTION_ENDPOINT = "/.netlify/functions/leaderboard-update";

type SyncState = "connecting" | "synced" | "error";
type TabMode = "all" | "latest";

interface GateAuthState {
  step: "password" | "code";
  password: string;
  challengeToken: string;
  maskedEmail: string;
  statusMsg: string;
  statusKind: "ok" | "error" | "";
}

const state: {
  entries: LeaderboardEntry[];
  loading: boolean;
  loadError: string | null;
  syncState: SyncState;
  syncLabel: string;
  tab: TabMode;
  sessionToken: string;
  gate: GateAuthState;
  consoleMsg: string;
  consoleKind: "ok" | "error" | "";
} = {
  entries: [],
  loading: true,
  loadError: null,
  syncState: isSupabaseConfigured ? "connecting" : "error",
  syncLabel: isSupabaseConfigured ? "CONNECTING" : "SUPABASE UNSET",
  tab: "all",
  sessionToken: readStoredSession(),
  gate: {
    step: "password",
    password: "",
    challengeToken: "",
    maskedEmail: "",
    statusMsg: "",
    statusKind: ""
  },
  consoleMsg: "",
  consoleKind: ""
};

const appRoot = document.getElementById("app") as HTMLElement;

function readStoredSession(): string {
  try {
    return window.sessionStorage.getItem(SESSION_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function writeStoredSession(token: string): void {
  state.sessionToken = token;
  try {
    if (token) {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore restricted storage contexts.
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function isGatePath(pathname = window.location.pathname): boolean {
  const clean = pathname.replace(/\/+$/, "") || "/";
  return clean === GATE_ROUTE;
}

function setRobotsMeta(noindex: boolean): void {
  const meta = document.querySelector('meta[name="robots"]');
  if (meta) {
    meta.setAttribute("content", noindex ? "noindex,nofollow" : "index,follow");
  }
}

function createCrownSvg(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 36 26");
  svg.setAttribute("class", "podium-crown");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute(
    "d",
    "M3 21L0.5 6.5L10.5 13L18 2L25.5 13L35.5 6.5L33 21H3ZM3 23H33V26H3V23Z"
  );
  path.setAttribute("fill", "#FFB800");
  svg.appendChild(path);
  return svg;
}

function initialsFromHandle(handle: string): string {
  const clean = handle.replace(/^@/, "");
  return clean.slice(0, 2).toUpperCase() || "?";
}

function formatScoreValue(wins: number): string {
  return formatScoreLabel(wins);
}

function getLatestEpisode(entries: LeaderboardEntry[]): number {
  return entries.reduce((max, row) => Math.max(max, row.last_episode ?? 0), 0);
}

function getVisibleEntries(): LeaderboardEntry[] {
  if (state.tab === "latest") {
    const latestEp = getLatestEpisode(state.entries);
    if (latestEp > 0) {
      return state.entries.filter((row) => row.last_episode === latestEp);
    }
  }
  return state.entries;
}

function renderTopHeader(): HTMLElement {
  const header = el("header", "app-header");
  const titleRow = el("div", "app-title-row");
  titleRow.append(el("h1", "app-title", "Leaderboard"));

  const badge = el("div", "sync-pill");
  badge.dataset.state = state.syncState;
  const syncLabel = el("span", undefined, state.syncLabel);
  syncLabel.id = "sync-status";
  badge.append(el("span", "sync-dot"), syncLabel);

  const subRow = el(
    "div",
    "app-subtitle",
    `COMMENT ARENA • LIVE LEADERBOARD • UPDATED DAILY`
  );

  titleRow.appendChild(badge);
  header.append(titleRow, subRow);
  return header;
}

function renderTabs(latestEp: number): HTMLElement {
  const bar = el("div", "tab-bar");

  const allBtn = el("button", "tab-btn", "Overall");
  allBtn.type = "button";
  allBtn.setAttribute("aria-selected", String(state.tab === "all"));
  allBtn.addEventListener("click", () => {
    state.tab = "all";
    renderRoute();
  });

  const epBtn = el("button", "tab-btn", latestEp > 0 ? `Episode ${latestEp}` : "Latest Ep");
  epBtn.type = "button";
  epBtn.setAttribute("aria-selected", String(state.tab === "latest"));
  epBtn.addEventListener("click", () => {
    state.tab = "latest";
    renderRoute();
  });

  const countTag = el("span", "tab-count", `${getVisibleEntries().length} Fighters`);

  bar.append(allBtn, epBtn, countTag);
  return bar;
}

function renderPodiumSlot(
  entry: LeaderboardEntry | undefined,
  rank: 1 | 2 | 3
): HTMLElement {
  const card = el("div", `podium-card podium-card--${rank}${entry ? "" : " podium-card--empty"}`);
  card.dataset.rank = String(rank);

  const avatarWrap = el("div", "podium-avatar-wrap");
  if (rank === 1) {
    avatarWrap.appendChild(createCrownSvg());
  }

  const avatar = el("div", `podium-avatar podium-avatar--${rank}`);
  if (entry) {
    avatar.style.setProperty("--avatar-bg", fighterColorForRank(rank - 1));
    avatar.textContent = initialsFromHandle(entry.handle);
  } else {
    avatar.textContent = "—";
  }

  const diamond = el("div", `rank-diamond rank-diamond--${rank}`);
  diamond.appendChild(el("span", undefined, String(rank)));
  avatarWrap.append(avatar, diamond);

  const body = el("div", "podium-body");
  if (entry) {
    const cleanName = entry.handle.replace(/^@/, "");
    body.append(
      el("div", "podium-name", cleanName),
      el("div", `podium-score podium-score--${rank}`, formatScoreValue(entry.wins)),
      el(
        "div",
        "podium-handle",
        entry.last_episode ? `${entry.handle} • Ep ${entry.last_episode}` : entry.handle
      )
    );
  } else {
    body.append(
      el("div", "podium-name podium-name--muted", "Open Slot"),
      el("div", `podium-score podium-score--${rank}`, "0 PTS"),
      el("div", "podium-handle", "Awaiting winner")
    );
  }

  card.append(avatarWrap, body);
  return card;
}

function renderPodium(topThree: LeaderboardEntry[]): HTMLElement {
  const stage = el("section", "podium-stage");
  // Order left -> center -> right: #2, #1, #3 matching reference layout
  stage.append(
    renderPodiumSlot(topThree[1], 2),
    renderPodiumSlot(topThree[0], 1),
    renderPodiumSlot(topThree[2], 3)
  );
  return stage;
}

function renderRunnerUps(entries: LeaderboardEntry[]): HTMLElement {
  const sheet = el("section", "runner-sheet");

  if (!entries.length) {
    sheet.appendChild(
      el("div", "empty-sheet", "Top 3 sit on the podium above. Fighters ranked #4+ appear here.")
    );
    return sheet;
  }

  const list = el("ol", "runner-list");
  entries.forEach((entry, idx) => {
    const rank = idx + 4;
    const row = el("li", "runner-row");
    row.dataset.rank = String(rank);

    const avatar = el("div", "runner-avatar");
    avatar.style.setProperty("--avatar-bg", fighterColorForRank(rank - 1));
    avatar.textContent = initialsFromHandle(entry.handle);

    const info = el("div", "runner-info");
    info.append(
      el("div", "runner-name", entry.handle.replace(/^@/, "")),
      el(
        "div",
        "runner-sub",
        entry.last_episode ? `${entry.handle} • Ep ${entry.last_episode}` : entry.handle
      )
    );

    const right = el("div", "runner-right");
    right.append(
      el("div", "runner-score", formatScoreValue(entry.wins)),
      el("div", "runner-rank", `#${rank}`)
    );

    row.append(avatar, info, right);
    list.appendChild(row);
  });

  sheet.appendChild(list);
  return sheet;
}

function renderPublicView(): HTMLElement {
  const shell = el("main", "app-shell");
  const visible = getVisibleEntries();
  const latestEp = getLatestEpisode(state.entries);

  shell.append(renderTopHeader(), renderTabs(latestEp));

  if (state.loadError) {
    shell.appendChild(el("div", "banner banner--error", state.loadError));
    return shell;
  }

  if (state.loading) {
    shell.appendChild(el("div", "empty-sheet", "Loading live leaderboard..."));
    return shell;
  }

  if (!state.entries.length) {
    shell.append(
      renderPodium([]),
      (() => {
        const sheet = el("section", "runner-sheet");
        sheet.appendChild(el("div", "empty-sheet", "No winners recorded yet."));
        return sheet;
      })()
    );
    return shell;
  }

  shell.append(renderPodium(visible.slice(0, 3)), renderRunnerUps(visible.slice(3)));
  return shell;
}

async function callGateApi(payload: Record<string, unknown>, bearerToken?: string): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;

  const response = await fetch(FUNCTION_ENDPOINT, {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });

  let data: Record<string, unknown> = {};
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    data = {};
  }

  if (response.status === 401 && bearerToken) {
    writeStoredSession("");
    renderGateView();
  }

  if (!response.ok) {
    throw new Error(typeof data.error === "string" ? data.error : `Request failed (${response.status})`);
  }
  return data;
}

function renderGateList(listEl: HTMLElement): void {
  listEl.replaceChildren();
  if (!state.entries.length) {
    listEl.appendChild(el("div", "empty-sheet", "No standings rows yet."));
    return;
  }

  for (const entry of state.entries) {
    const row = el("div", "admin-item");
    const meta = el("div", "admin-item-meta");
    meta.append(
      el("span", "admin-item-handle", entry.handle),
      el(
        "span",
        "admin-item-sub",
        `${formatScoreLabel(entry.wins)}${entry.last_episode ? ` • EP ${entry.last_episode}` : ""}`
      )
    );

    const actions = el("div", "gate-actions");
    const winBtn = el("button", "btn btn--accent", "+1 WIN");
    winBtn.type = "button";
    winBtn.addEventListener("click", async () => {
      try {
        await callGateApi(
          {
            action: "increment_win",
            handle: entry.handle,
            episode: entry.last_episode ?? undefined
          },
          state.sessionToken
        );
        state.consoleMsg = `Saved ${entry.handle}`;
        state.consoleKind = "ok";
        await refreshLeaderboard();
        renderGateView();
      } catch (err) {
        state.consoleMsg = err instanceof Error ? err.message : "Update failed";
        state.consoleKind = "error";
        renderGateView();
      }
    });

    const delBtn = el("button", "btn btn--danger", "Delete");
    delBtn.type = "button";
    delBtn.addEventListener("click", async () => {
      try {
        await callGateApi({ action: "delete_entry", id: entry.id }, state.sessionToken);
        state.consoleMsg = `Removed ${entry.handle}`;
        state.consoleKind = "ok";
        await refreshLeaderboard();
        renderGateView();
      } catch (err) {
        state.consoleMsg = err instanceof Error ? err.message : "Delete failed";
        state.consoleKind = "error";
        renderGateView();
      }
    });

    actions.append(winBtn, delBtn);
    row.append(meta, actions);
    listEl.appendChild(row);
  }
}

function renderGateView(): void {
  setRobotsMeta(true);

  const shell = el("main", "app-shell gate-shell");
  const card = el("section", "gate-card");

  const head = el("div", "gate-head");
  head.append(
    el("h1", "gate-title", state.sessionToken ? "Arena Gate Console" : "Restricted Arena Gate"),
    el("span", "gate-meta", state.sessionToken ? "UNLOCKED" : "PASSWORD + EMAIL OTP")
  );
  card.appendChild(head);

  if (!state.sessionToken) {
    if (state.gate.statusMsg) {
      card.appendChild(
        el("div", `banner ${state.gate.statusKind === "error" ? "banner--error" : "banner--ok"}`, state.gate.statusMsg)
      );
    }

    if (state.gate.step === "password") {
      const form = el("form", "gate-form");
      const pwField = el("div", "field");
      const pwLabel = el("label", undefined, "Creator Password");
      pwLabel.htmlFor = "gate-password";
      const pwInput = el("input");
      pwInput.id = "gate-password";
      pwInput.type = "password";
      pwInput.required = true;
      pwInput.autocomplete = "current-password";
      pwInput.placeholder = "Enter gate password";
      pwField.append(pwLabel, pwInput);

      const submitBtn = el("button", "btn btn--primary", "Send Email Verification Code");
      submitBtn.type = "submit";

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const password = pwInput.value.trim();
        if (!password) return;
        submitBtn.disabled = true;
        submitBtn.textContent = "Verifying...";
        try {
          const res = await callGateApi({ action: "request_code", password });
          state.gate = {
            step: "code",
            password,
            challengeToken: typeof res.challengeToken === "string" ? res.challengeToken : "",
            maskedEmail: typeof res.maskedEmail === "string" ? res.maskedEmail : "creator email",
            statusMsg: `6-digit code sent to ${typeof res.maskedEmail === "string" ? res.maskedEmail : "your email"}.`,
            statusKind: "ok"
          };
        } catch (err) {
          state.gate.statusMsg = err instanceof Error ? err.message : "Password check failed";
          state.gate.statusKind = "error";
        }
        renderGateView();
      });

      form.append(pwField, submitBtn);
      card.appendChild(form);
    } else {
      const form = el("form", "gate-form");
      const codeField = el("div", "field");
      const codeLabel = el("label", undefined, `6-Digit Code (${state.gate.maskedEmail})`);
      codeLabel.htmlFor = "gate-code";
      const codeInput = el("input");
      codeInput.id = "gate-code";
      codeInput.type = "text";
      codeInput.inputMode = "numeric";
      codeInput.autocomplete = "one-time-code";
      codeInput.maxLength = 8;
      codeInput.required = true;
      codeInput.placeholder = "123456";
      codeField.append(codeLabel, codeInput);

      const actions = el("div", "gate-actions");
      const verifyBtn = el("button", "btn btn--primary", "Verify & Unlock");
      verifyBtn.type = "submit";

      const resetBtn = el("button", "btn btn--ghost", "Start Over");
      resetBtn.type = "button";
      resetBtn.addEventListener("click", () => {
        state.gate = {
          step: "password",
          password: "",
          challengeToken: "",
          maskedEmail: "",
          statusMsg: "",
          statusKind: ""
        };
        renderGateView();
      });

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const code = codeInput.value.trim();
        if (!code) return;
        verifyBtn.disabled = true;
        verifyBtn.textContent = "Checking Code...";
        try {
          const res = await callGateApi({
            action: "verify_code",
            password: state.gate.password,
            code,
            challengeToken: state.gate.challengeToken || undefined
          });
          if (typeof res.sessionToken !== "string") {
            throw new Error("Missing session token");
          }
          writeStoredSession(res.sessionToken);
          state.gate = {
            step: "password",
            password: "",
            challengeToken: "",
            maskedEmail: "",
            statusMsg: "",
            statusKind: ""
          };
          state.consoleMsg = "Creator gate unlocked for 12 hours.";
          state.consoleKind = "ok";
        } catch (err) {
          state.gate.statusMsg = err instanceof Error ? err.message : "Invalid code";
          state.gate.statusKind = "error";
        }
        renderGateView();
      });

      actions.append(verifyBtn, resetBtn);
      form.append(codeField, actions);
      card.appendChild(form);
    }

    shell.appendChild(card);
    appRoot.replaceChildren(shell);
    return;
  }

  if (state.consoleMsg) {
    card.appendChild(
      el("div", `banner ${state.consoleKind === "error" ? "banner--error" : "banner--ok"}`, state.consoleMsg)
    );
  }

  const form = el("form", "gate-form");
  const row = el("div", "field-row");

  const handleField = el("div", "field");
  const handleLabel = el("label", undefined, "Comment Handle");
  handleLabel.htmlFor = "gate-handle";
  const handleInput = el("input");
  handleInput.id = "gate-handle";
  handleInput.placeholder = "@Comment_3";
  handleInput.required = true;
  handleField.append(handleLabel, handleInput);

  const winsField = el("div", "field");
  const winsLabel = el("label", undefined, "Exact Wins");
  winsLabel.htmlFor = "gate-wins";
  const winsInput = el("input");
  winsInput.id = "gate-wins";
  winsInput.type = "number";
  winsInput.min = "0";
  winsInput.placeholder = "opt.";
  winsField.append(winsLabel, winsInput);

  const epField = el("div", "field");
  const epLabel = el("label", undefined, "Episode");
  epLabel.htmlFor = "gate-episode";
  const epInput = el("input");
  epInput.id = "gate-episode";
  epInput.type = "number";
  epInput.min = "1";
  epInput.placeholder = "opt.";
  epField.append(epLabel, epInput);

  row.append(handleField, winsField, epField);

  const actions = el("div", "gate-actions");
  const addWinBtn = el("button", "btn btn--accent", "+1 WIN");
  addWinBtn.type = "submit";

  const setExactBtn = el("button", "btn btn--primary", "Set Standing");
  setExactBtn.type = "button";

  const lockBtn = el("button", "btn btn--ghost", "Lock Gate");
  lockBtn.type = "button";
  lockBtn.addEventListener("click", () => {
    writeStoredSession("");
    state.consoleMsg = "";
    renderGateView();
  });

  const submitStanding = async (mode: "increment_win" | "set_entry") => {
    const normalized = normalizeHandle(handleInput.value);
    if (!normalized) {
      state.consoleMsg = "Enter a valid @handle";
      state.consoleKind = "error";
      renderGateView();
      return;
    }
    const ep = epInput.value.trim() ? Number(epInput.value) : undefined;
    const payload: Record<string, unknown> = { action: mode, handle: normalized, episode: ep };
    if (mode === "set_entry") {
      const wins = Number(winsInput.value);
      if (!Number.isInteger(wins) || wins < 0) {
        state.consoleMsg = "Exact wins must be a non-negative integer";
        state.consoleKind = "error";
        renderGateView();
        return;
      }
      payload.wins = wins;
    }
    try {
      await callGateApi(payload, state.sessionToken);
      state.consoleMsg = `Saved ${normalized}`;
      state.consoleKind = "ok";
      await refreshLeaderboard();
    } catch (err) {
      state.consoleMsg = err instanceof Error ? err.message : "Failed to save";
      state.consoleKind = "error";
    }
    renderGateView();
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitStanding("increment_win");
  });
  setExactBtn.addEventListener("click", () => void submitStanding("set_entry"));

  actions.append(addWinBtn, setExactBtn, lockBtn);
  form.append(row, actions);

  const listWrap = el("div", "admin-list");
  listWrap.id = "gate-standings-list";
  renderGateList(listWrap);

  card.append(form, listWrap);
  shell.appendChild(card);
  appRoot.replaceChildren(shell);
}

function renderRoute(): void {
  if (isGatePath()) {
    renderGateView();
    return;
  }
  setRobotsMeta(false);
  appRoot.replaceChildren(renderPublicView());
}

async function refreshLeaderboard(): Promise<void> {
  if (!isSupabaseConfigured) {
    state.loading = false;
    state.loadError = "Supabase environment variables are missing.";
    return;
  }

  try {
    const { entries, error } = await fetchLeaderboardEntries();
    state.entries = entries;
    state.loadError = error;
  } catch (err) {
    state.loadError = err instanceof Error ? err.message : "Unable to load standings.";
  } finally {
    state.loading = false;
  }
}

async function bootstrap(): Promise<void> {
  window.addEventListener("popstate", renderRoute);
  renderRoute();

  await refreshLeaderboard();
  if (isGatePath()) {
    const existingList = document.getElementById("gate-standings-list");
    if (existingList) renderGateList(existingList);
  } else {
    renderRoute();
  }

  if (isSupabaseConfigured) {
    subscribeLeaderboard(
      (payload) => {
        state.entries = sortEntries(applyRealtimeChange(state.entries, payload));
        if (isGatePath()) {
          const existingList = document.getElementById("gate-standings-list");
          if (existingList) renderGateList(existingList);
        } else {
          renderRoute();
        }
      },
      (status) => {
        if (status === "SUBSCRIBED") {
          state.syncState = "synced";
          state.syncLabel = "REALTIME SYNCED";
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          state.syncState = "error";
          state.syncLabel = "RECONNECTING";
        } else {
          state.syncState = "connecting";
          state.syncLabel = "CONNECTING";
        }
        if (!isGatePath()) renderRoute();
      }
    );
  }
}

void bootstrap();
