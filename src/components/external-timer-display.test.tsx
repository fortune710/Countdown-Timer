import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import ExternalTimerDisplay from "./external-timer-display";

type Moment = { id: string; title: string; duration: number };
type EventCallback = (event: { payload: unknown }) => void;

const ipc = vi.hoisted(() => {
  const listeners = new Map<string, Set<EventCallback>>();
  const moments: Moment[] = [
    { id: "opening", title: "Opening worship", duration: 300 },
    { id: "message", title: "Message", duration: 1200 },
  ];

  const dispatch = (name: string, payload?: unknown) => {
    for (const callback of listeners.get(name) ?? []) callback({ payload });
  };

  return {
    listeners,
    moments,
    dispatch,
    invoke: vi.fn(async (command: string, _args?: { seconds: number; timerId: string }) => {
      void _args;
      if (command === "load_schedules") return JSON.stringify(moments);
    }),
    emitTo: vi.fn(async (_target: string, name: string, payload?: unknown) => {
      dispatch(name, payload);
    }),
  };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, callback: EventCallback) => {
    const callbacks = ipc.listeners.get(name) ?? new Set<EventCallback>();
    callbacks.add(callback);
    ipc.listeners.set(name, callbacks);
    return () => callbacks.delete(callback);
  }),
  emitTo: ipc.emitTo,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main" }),
}));

// The timer page contains monitor controls; this keeps the test focused on the
// real App state, event bridge, and external display without opening a monitor.
vi.mock("@/components/timer-layout", () => ({
  default: ({
    currentEventIndex,
    isTimeUp,
    handlePlay,
    moveToNextEvent,
    onExternalTimerChange,
    resetSchedule,
    timeLeft,
    timerError,
    extraTime,
  }: {
    currentEventIndex: number;
    isTimeUp: boolean;
    handlePlay: () => void;
    moveToNextEvent: () => void;
    onExternalTimerChange: (open: boolean) => void;
    resetSchedule: () => void;
    timeLeft: number;
    timerError: string | null;
    extraTime: number;
  }) => (
    <section>
      <output aria-label="Current moment number">{currentEventIndex + 1}</output>
      <output aria-label="Timer status">{isTimeUp ? "Time up" : "Ready or running"}</output>
      <output aria-label="Remaining seconds">{timeLeft}</output>
      <output aria-label="Overtime seconds">{extraTime}</output>
      {timerError && <div role="alert">{timerError}</div>}
      <button onClick={handlePlay}>Start moment</button>
      <button onClick={moveToNextEvent}>Skip moment</button>
      <button onClick={resetSchedule}>Reset moment</button>
      <button onClick={() => onExternalTimerChange(true)}>Open display</button>
    </section>
  ),
}));
vi.mock("@/pages/schedule-entry", () => ({
  default: ({ schedules, currentEventIndex, isTimerPending, addSchedule, deleteSchedule, updateSchedule, reorderSchedules }: {
    schedules: Moment[];
    currentEventIndex: number;
    isTimerPending: boolean;
    addSchedule: (title: string, duration: number) => void;
    deleteSchedule: (id: string) => void;
    updateSchedule: (id: string, title: string, duration: number) => void;
    reorderSchedules: (items: Moment[]) => void;
  }) => (
    <section>
      <output aria-label="Schedule editing">{isTimerPending ? "Unavailable" : "Available"}</output>
      <output aria-label="Schedule order">{schedules.map((item) => item.title).join(", ")}</output>
      <output aria-label="Active schedule title">{schedules[currentEventIndex]?.title}</output>
      <button onClick={() => addSchedule("New moment", 60)}>Add</button>
      <button onClick={() => deleteSchedule("message")}>Delete</button>
      <button onClick={() => updateSchedule("message", "Changed", 60)}>Edit</button>
      <button onClick={() => reorderSchedules([...schedules].reverse())}>Reorder</button>
    </section>
  ),
}));

function sendTimerTick(seconds: number) {
  const lastStart = ipc.invoke.mock.calls.filter(([command]) => command === "start_timer").at(-1);
  const timerId = lastStart?.[1]?.timerId;
  act(() => ipc.dispatch("timer-update", timerId ? { timerId, seconds } : seconds));
}

async function renderMainWindow() {
  const main = render(<App />);
  await waitFor(() => expect(ipc.invoke).toHaveBeenCalledWith("load_schedules"));
  await waitFor(() => expect(ipc.listeners.get("external-timer-ready")?.size).toBe(1));
  await waitFor(() => expect(screen.getByRole("button", { name: "Start moment" })).toBeEnabled());
  return main;
}

async function advanceToMessage(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Start moment" }));
  sendTimerTick(0);
  await screen.findByText("Time up");
  await user.click(screen.getByRole("button", { name: "Start moment" }));
  await waitFor(() => expect(screen.getByLabelText("Current moment number")).toHaveTextContent("2"));
}

beforeEach(() => {
  ipc.listeners.clear();
  ipc.invoke.mockClear();
  ipc.emitTo.mockClear();
  ipc.moments.splice(0, ipc.moments.length,
    { id: "opening", title: "Opening worship", duration: 300 },
    { id: "message", title: "Message", duration: 1200 },
  );
  window.history.replaceState({}, "", "/timer");
});

describe("external timer display", () => {
  it("makes the service editor inert and explains why while a timer operation is pending", async () => {
    const { default: ScheduleEntryPage } = await vi.importActual<typeof import("@/pages/schedule-entry")>("@/pages/schedule-entry");
    const { container, rerender } = render(<ScheduleEntryPage
      schedules={ipc.moments}
      currentEventIndex={0}
      isTimerPending
      addSchedule={vi.fn()}
      deleteSchedule={vi.fn()}
      updateSchedule={vi.fn()}
      reorderSchedules={vi.fn()}
    />);
    expect(screen.getByText("Please wait for the timer operation to finish before editing the service.")).toHaveAttribute("role", "status");
    expect(container.querySelector(".schedule-workspace")).toHaveAttribute("inert");
    rerender(<ScheduleEntryPage
      schedules={ipc.moments}
      currentEventIndex={0}
      isTimerPending={false}
      addSchedule={vi.fn()}
      deleteSchedule={vi.fn()}
      updateSchedule={vi.fn()}
      reorderSchedules={vi.fn()}
    />);
    expect(screen.queryByText("Please wait for the timer operation to finish before editing the service.")).not.toBeInTheDocument();
    expect(container.querySelector(".schedule-workspace")).not.toHaveAttribute("inert");
  });

  it("prevents service edits while starting the next moment", async () => {
    await renderMainWindow();
    let finishStart!: () => void;
    ipc.invoke.mockImplementationOnce(() => new Promise((resolve) => { finishStart = () => resolve(undefined); }));
    fireEvent.click(screen.getByRole("button", { name: "Skip moment" }));
    fireEvent.click(screen.getByRole("link", { name: "Service" }));
    expect(screen.getByLabelText("Schedule editing")).toHaveTextContent("Unavailable");
    for (const action of ["Add", "Delete", "Edit", "Reorder"]) {
      fireEvent.click(screen.getByRole("button", { name: action }));
    }
    expect(screen.getByLabelText("Schedule order")).toHaveTextContent("Opening worship, Message");
    expect(ipc.invoke).not.toHaveBeenCalledWith("save_schedules", expect.anything());
    await act(async () => finishStart());
    expect(screen.getByLabelText("Active schedule title")).toHaveTextContent("Message");
    expect(screen.getByLabelText("Schedule editing")).toHaveTextContent("Available");
    fireEvent.click(screen.getByRole("button", { name: "Reorder" }));
    expect(screen.getByLabelText("Schedule order")).toHaveTextContent("Message, Opening worship");
    expect(screen.getByLabelText("Active schedule title")).toHaveTextContent("Message");
  });
  it("keeps the first moment's duration when a reset zero arrives", async () => {
    await renderMainWindow();
    fireEvent.click(screen.getByRole("button", { name: "Start moment" }));
    await act(async () => {});
    sendTimerTick(200);
    fireEvent.click(screen.getByRole("button", { name: "Reset moment" }));
    await act(async () => {});
    sendTimerTick(0);
    expect(screen.getByLabelText("Remaining seconds")).toHaveTextContent("300");
    expect(screen.getByLabelText("Timer status")).toHaveTextContent("Ready or running");
  });

  it("ignores a late completion from the item skipped at zero", async () => {
    await renderMainWindow();
    fireEvent.click(screen.getByRole("button", { name: "Start moment" }));
    await act(async () => {});
    const first = ipc.invoke.mock.calls.at(-1)?.[1] as { timerId: string };
    expect(first.timerId).toBeTruthy();
    act(() => ipc.dispatch("timer-update", { timerId: first.timerId, seconds: 1 }));
    fireEvent.click(screen.getByRole("button", { name: "Skip moment" }));
    await act(async () => {});
    const second = ipc.invoke.mock.calls.at(-1)?.[1] as { timerId: string };
    expect(second.timerId).not.toBe(first.timerId);
    act(() => ipc.dispatch("timer-update", { timerId: first.timerId, seconds: 0 }));
    expect(screen.getByLabelText("Timer status")).toHaveTextContent("Ready or running");
    expect(screen.getByLabelText("Remaining seconds")).toHaveTextContent("1200");
  });

  it.each(["Start moment", "Skip moment"])("reports a failed %s command without switching or running", async (control) => {
    await renderMainWindow();
    ipc.invoke.mockRejectedValueOnce(new Error("backend unavailable"));
    fireEvent.click(screen.getByRole("button", { name: control }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not start the timer");
    expect(screen.getByLabelText("Current moment number")).toHaveTextContent("1");
    expect(screen.getByLabelText("Remaining seconds")).toHaveTextContent("300");
    expect(screen.getByLabelText("Timer status")).toHaveTextContent("Ready or running");
  });

  it("keeps completion from the current timer if a pending skip fails", async () => {
    await renderMainWindow();
    fireEvent.click(screen.getByRole("button", { name: "Start moment" }));
    await act(async () => {});
    const firstTimerId = ipc.invoke.mock.calls.at(-1)?.[1]?.timerId;
    let rejectSkip!: (error: Error) => void;
    ipc.invoke.mockImplementationOnce(() => new Promise((_, reject) => { rejectSkip = reject; }));
    fireEvent.click(screen.getByRole("button", { name: "Skip moment" }));
    act(() => ipc.dispatch("timer-update", { timerId: firstTimerId, seconds: 0, completedAt: Date.now() }));
    await act(async () => rejectSkip(new Error("backend unavailable")));
    expect(screen.getByLabelText("Current moment number")).toHaveTextContent("1");
    expect(screen.getByLabelText("Timer status")).toHaveTextContent("Time up");
    expect(screen.getByLabelText("Remaining seconds")).toHaveTextContent("0");
  });

  it("resets the external display to the first duration", async () => {
    await renderMainWindow();
    fireEvent.click(screen.getByRole("button", { name: "Open display" }));
    render(<ExternalTimerDisplay />);
    await screen.findByRole("heading", { name: "Opening worship" });
    fireEvent.click(screen.getByRole("button", { name: "Start moment" }));
    await act(async () => {});
    sendTimerTick(200);
    expect(screen.getByRole("timer")).toHaveTextContent("03:20");
    fireEvent.click(screen.getByRole("button", { name: "Reset moment" }));
    await act(async () => {});
    expect(screen.getByRole("timer")).toHaveTextContent("05:00");
  });

  it("waits for a reset to finish before accepting another start", async () => {
    await renderMainWindow();
    fireEvent.click(screen.getByRole("button", { name: "Start moment" }));
    await act(async () => {});
    let finishReset!: () => void;
    ipc.invoke.mockImplementationOnce(() => new Promise((resolve) => { finishReset = () => resolve(undefined); }));
    fireEvent.click(screen.getByRole("button", { name: "Reset moment" }));
    fireEvent.click(screen.getByRole("button", { name: "Start moment" }));
    expect(ipc.invoke.mock.calls.filter(([command]) => command === "start_timer")).toHaveLength(1);
    await act(async () => finishReset());
    fireEvent.click(screen.getByRole("button", { name: "Start moment" }));
    await act(async () => {});
    expect(ipc.invoke.mock.calls.filter(([command]) => command === "start_timer")).toHaveLength(2);
  });

  it("resets and starts with the first duration after a prior schedule reorder", async () => {
    await renderMainWindow();
    fireEvent.click(screen.getByRole("link", { name: "Service" }));
    fireEvent.click(screen.getByRole("button", { name: "Reorder" }));
    fireEvent.click(screen.getByRole("link", { name: "Timer" }));
    let finishReset!: () => void;
    ipc.invoke.mockImplementationOnce(() => new Promise((resolve) => { finishReset = () => resolve(undefined); }));
    fireEvent.click(screen.getByRole("button", { name: "Reset moment" }));
    fireEvent.click(screen.getByRole("link", { name: "Service" }));
    fireEvent.click(screen.getByRole("button", { name: "Reorder" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByLabelText("Schedule order")).toHaveTextContent("Message, Opening worship");
    await act(async () => finishReset());
    fireEvent.click(screen.getByRole("link", { name: "Timer" }));
    expect(screen.getByLabelText("Remaining seconds")).toHaveTextContent("1200");
    fireEvent.click(screen.getByRole("button", { name: "Start moment" }));
    await act(async () => {});
    expect(ipc.invoke).toHaveBeenCalledWith("start_timer", expect.objectContaining({ seconds: 1200 }));
  });

  it("does not let a delayed snapshot rewind a newer external timer tick", async () => {
    render(<ExternalTimerDisplay />);
    await waitFor(() => expect(ipc.listeners.get("schedule-update")?.size).toBe(1));
    const snapshot = { schedules: ipc.moments, currentEventIndex: 0, timeLeft: 300, isRunning: true, isTimeUp: false, extraTimeUsed: 0, timerId: "timer-a", revision: 1, sessionId: "main" };
    act(() => ipc.dispatch("schedule-update", snapshot));
    act(() => ipc.dispatch("timer-update", { timerId: "timer-a", seconds: 250 }));
    expect(screen.getByRole("timer")).toHaveTextContent("04:10");
    act(() => ipc.dispatch("schedule-update", { ...snapshot, revision: 2 }));
    expect(screen.getByRole("timer")).toHaveTextContent("04:10");
  });

  it("accepts a new main session and ignores delayed snapshots from the replaced session", async () => {
    render(<ExternalTimerDisplay />);
    await waitFor(() => expect(ipc.listeners.get("schedule-update")?.size).toBe(1));
    const snapshot = { schedules: ipc.moments, currentEventIndex: 0, timeLeft: 300, isRunning: false, isTimeUp: false, extraTimeUsed: 0, timerId: null, completedAt: null };
    act(() => ipc.dispatch("schedule-update", { ...snapshot, sessionId: "old", revision: 20 }));
    expect(screen.getByRole("heading", { name: "Opening worship" })).toBeInTheDocument();
    act(() => ipc.dispatch("schedule-update", { ...snapshot, sessionId: "new", revision: 1, currentEventIndex: 1, timeLeft: 1200 }));
    expect(screen.getByRole("heading", { name: "Message" })).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("20:00");
    act(() => ipc.dispatch("schedule-update", { ...snapshot, sessionId: "old", revision: 21 }));
    expect(screen.getByRole("heading", { name: "Message" })).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("20:00");
  });

  it("resynchronizes an existing external display after the main window reloads", async () => {
    const main = await renderMainWindow();
    render(<ExternalTimerDisplay />);
    await screen.findByRole("heading", { name: "Opening worship" });
    fireEvent.click(screen.getByRole("button", { name: "Skip moment" }));
    await screen.findByRole("heading", { name: "Message" });
    const oldSnapshot = ipc.emitTo.mock.calls.filter(([, event]) => event === "schedule-update").at(-1)?.[2] as { sessionId: string };
    main.unmount();
    await renderMainWindow();
    await screen.findByRole("heading", { name: "Opening worship" });
    const newSnapshot = ipc.emitTo.mock.calls.filter(([, event]) => event === "schedule-update").at(-1)?.[2] as { sessionId: string };
    expect(newSnapshot.sessionId).not.toBe(oldSnapshot.sessionId);
    fireEvent.click(screen.getByRole("button", { name: "Skip moment" }));
    await screen.findByRole("heading", { name: "Message" });
    expect(screen.getByRole("timer")).toHaveTextContent("20:00");
  });

  it("uses the shared completion time when overtime callbacks are delayed", async () => {
    await renderMainWindow();
    fireEvent.click(screen.getByRole("button", { name: "Open display" }));
    render(<ExternalTimerDisplay />);
    await screen.findByRole("heading", { name: "Opening worship" });
    fireEvent.click(screen.getByRole("button", { name: "Start moment" }));
    await waitFor(() => expect(ipc.invoke).toHaveBeenCalledWith("start_timer", expect.anything()));
    await act(async () => {});
    sendTimerTick(300);
    vi.useFakeTimers();
    try {
      const completedAt = Date.now();
      const timerId = ipc.invoke.mock.calls.filter(([name]) => name === "start_timer").at(-1)?.[1]?.timerId;
      act(() => ipc.dispatch("timer-update", { timerId, seconds: 0, completedAt }));
      act(() => {
        vi.setSystemTime(completedAt + 60_000);
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByLabelText("Overtime seconds")).toHaveTextContent("61");
      expect(screen.getByRole("timer")).toHaveTextContent("-01:01");
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([
    ["Start moment", "starting the next moment"],
    ["Skip moment", "skipping to the next moment"],
  ])("clears overtime in the next display snapshot when %s", async (control) => {
    await renderMainWindow();
    fireEvent.click(screen.getByRole("button", { name: "Open display" }));
    render(<ExternalTimerDisplay />);
    await screen.findByRole("heading", { name: "Opening worship" });
    fireEvent.click(screen.getByRole("button", { name: "Start moment" }));
    await act(async () => {});
    sendTimerTick(300);
    vi.useFakeTimers();
    try {
      sendTimerTick(0);
      expect(screen.getByLabelText("Timer status")).toHaveTextContent("Time up");
      act(() => vi.advanceTimersByTime(60_000));
      expect(screen.getByRole("timer")).toHaveTextContent("-01:00");
      fireEvent.click(screen.getByRole("button", { name: control }));
      await act(async () => {});
      expect(screen.getByLabelText("Current moment number")).toHaveTextContent("2");
      expect(screen.getByRole("heading", { name: "Message" })).toBeInTheDocument();
      expect(screen.getByRole("timer")).toHaveTextContent("20:00");
      expect(ipc.invoke).toHaveBeenCalledWith("start_timer", expect.objectContaining({ seconds: 1200 }));
      const nextSnapshots = ipc.emitTo.mock.calls.filter(([, name, payload]) =>
        name === "schedule-update" && (payload as { currentEventIndex?: number })?.currentEventIndex === 1,
      );
      expect(nextSnapshots.length).toBeGreaterThan(0);
      for (const [, , snapshot] of nextSnapshots) expect(snapshot).toEqual(expect.objectContaining({
        currentEventIndex: 1,
        timeLeft: 1200,
        isTimeUp: false,
        extraTimeUsed: 0,
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the active moment's title and remaining duration, then follows timer ticks", async () => {
    const user = userEvent.setup();
    await renderMainWindow();
    await advanceToMessage(user);

    render(<ExternalTimerDisplay />);

    expect(await screen.findByRole("heading", { name: "Message" })).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("20:00");
    expect(screen.getByText("Service complete")).toBeInTheDocument();

    sendTimerTick(1199);
    expect(screen.getByRole("timer")).toHaveTextContent("19:59");
  });

  it("requests fresh state after the external display disconnects and reopens", async () => {
    const user = userEvent.setup();
    await renderMainWindow();
    const firstDisplay = render(<ExternalTimerDisplay />);
    expect(await screen.findByRole("heading", { name: "Opening worship" })).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("05:00");

    firstDisplay.unmount();
    await advanceToMessage(user);
    render(<ExternalTimerDisplay />);

    expect(await screen.findByRole("heading", { name: "Message" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Opening worship" })).not.toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("20:00");
    expect(ipc.emitTo).toHaveBeenCalledWith("main", "external-timer-ready");
  });

  it("shows the first scheduled moment at full duration when nothing is running", async () => {
    await renderMainWindow();
    render(<ExternalTimerDisplay />);

    expect(await screen.findByRole("heading", { name: "Opening worship" })).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("05:00");

    sendTimerTick(0); // A reset, not the end of a running moment.
    expect(screen.getByRole("timer")).toHaveTextContent("05:00");
    expect(screen.getByRole("timer")).not.toHaveTextContent("TIME UP");
  });

  it("shows a neutral fallback when the service has no moments", async () => {
    ipc.moments.splice(0);
    await renderMainWindow();
    render(<ExternalTimerDisplay />);

    expect(await screen.findByRole("heading", { name: "Service moment" })).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("00:00");
    expect(screen.getByText("Service complete")).toBeInTheDocument();
  });
});
