import { BrowserRouter, Routes, Route, NavLink } from 'react-router-dom'
import { CalendarBlank, Timer } from '@phosphor-icons/react'
import ScheduleEntryPage from './pages/schedule-entry'
import TimerPage from './components/timer-layout'
import ExternalTimerDisplay from './components/external-timer-display'

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

import './App.css'
import './index.css'

interface ScheduleItem {
  title: string;
  duration: number;
  id: string;
}

interface TimerUpdate {
  timerId: string;
  seconds: number;
  completedAt: number | null;
}


function App() {
  const isExternalDisplay = window.location.pathname === '/external-timer';
  // List of events with title and duration
  const [schedules, setSchedules] = useState<Array<ScheduleItem>>([]);

  //Index of current event in schedule array
  const [currentEventIndex, setCurrentEventIndex] = useState(0);

  //Number of seconds left
  const [timeLeft, setTimeLeft] = useState(0);

  //If timer is running
  const [isRunning, setIsRunning] = useState(false);

  //If schedule is loaded
  const [isLoaded, setIsLoaded] = useState(false);

  //If current event is finished
  const [isTimeUp, setIsTimeUp] = useState(false);

  //If external timer window is open
  const [isExternalTimerOpen, setIsExternalTimerOpen] = useState(false);

  //If this window is the external timer (hide nav bar)
  const [isExternalWindow, setIsExternalWindow] = useState(false);

  //Number of seconds used after time up
  const [extraTimeUsed, setExtraTimeUsed] = useState(0);
  const [completedAt, setCompletedAt] = useState<number | null>(null);
  const [timerId, setTimerId] = useState<string | null>(null);
  const activeTimerId = useRef<string | null>(null);
  const pendingStart = useRef(false);
  const pendingTick = useRef<{ seconds: number; completedAt: number | null } | null>(null);
  const previousDuringStart = useRef<{ timerId: string | null; tick: { seconds: number; completedAt: number | null } | null } | null>(null);
  const [isTimerPending, setIsTimerPending] = useState(false);
  const [timerError, setTimerError] = useState<string | null>(null);
  const externalSnapshot = useRef({ schedules, currentEventIndex, timeLeft, isRunning, isTimeUp, extraTimeUsed, timerId, completedAt });
  externalSnapshot.current = { schedules, currentEventIndex, timeLeft, isRunning, isTimeUp, extraTimeUsed, timerId, completedAt };
  const snapshotRevision = useRef(0);
  const [sessionId] = useState(() => crypto.randomUUID());
  const sendExternalSnapshot = useCallback(() => {
    const revision = ++snapshotRevision.current;
    return emitTo('external-timer', 'schedule-update', { ...externalSnapshot.current, revision, sessionId });
  }, [sessionId]);

  const loadSchedules = useCallback(async () => {
    try {
      console.log("Loading schedules...");
      const data: string = await invoke("load_schedules");
      const parsedSchedules = JSON.parse(data) as Array<ScheduleItem>;
      console.log("Schedules loaded:", parsedSchedules);

      // Ensure all items have IDs (handling legacy data)
      const sanitizedSchedules = parsedSchedules.map(item => ({
        ...item,
        id: item.id || `${item.title}-${item.duration}-${Math.random().toString(36).substring(2, 9)}`
      }));

      setSchedules(sanitizedSchedules);

      if (sanitizedSchedules.length > 0) {
        // Set initial state based on the first event
        setCurrentEventIndex(0);
        setTimeLeft(sanitizedSchedules[0].duration);
        setIsRunning(false); // Ensure timer is not running initially
        setIsTimeUp(false); // Ensure time is not up initially
      } else {
        // Handle empty schedule case
        setCurrentEventIndex(0);
        setTimeLeft(0);
        setIsRunning(false);
        setIsTimeUp(false);
      }
      setIsLoaded(true);
    } catch (error) {
      console.error("Failed to load schedules:", error);
      setSchedules([]);
      setTimeLeft(0);
      setCurrentEventIndex(0);
      setIsRunning(false);
      setIsTimeUp(false);
      setIsLoaded(true); // Mark as loaded even on error to show message
    }
  }, []); // Empty dependency array - load only once

  // Detect if this is the external timer window
  useEffect(() => {
    try {
      const win = getCurrentWindow();
      if (win.label === 'external-timer') {
        setIsExternalWindow(true);
      }
    } catch (e) {
      console.error('Failed to detect window label:', e);
    }
  }, []);

  //Use these
  useEffect(() => {
    if (!isExternalDisplay) loadSchedules();
  }, [loadSchedules, isExternalDisplay]);

  const saveSchedulesToBackend = async (updatedSchedules: ScheduleItem[]) => {
    try {
      await invoke("save_schedules", { schedules: JSON.stringify(updatedSchedules) });
    } catch (error) {
      console.error("Failed to save schedules:", error);
    }
  };

  const addSchedule = (title: string, durationInSeconds: number) => {
    if (pendingStart.current) return;
    const newId = `${title}-${durationInSeconds}-${Date.now()}`;
    const newSchedule: ScheduleItem = { title, duration: durationInSeconds, id: newId };
    const updatedSchedules = [...schedules, newSchedule];
    setSchedules(updatedSchedules);
    saveSchedulesToBackend(updatedSchedules);

    // If it's the first schedule, set as current
    if (updatedSchedules.length === 1) {
      setCurrentEventIndex(0);
      setTimeLeft(durationInSeconds);
    }
  };

  const deleteSchedule = (id: string) => {
    if (pendingStart.current) return;
    const updatedSchedules = schedules.filter((item) => item.id !== id);
    setSchedules(updatedSchedules);
    saveSchedulesToBackend(updatedSchedules);

    // If we're deleting the current event or an event before it, adjust the index
    const deletedIndex = schedules.findIndex(item => item.id === id);
    if (deletedIndex <= currentEventIndex && currentEventIndex > 0) {
      setCurrentEventIndex(prev => prev - 1);
    }

    // Update timeLeft if the current event changed or was deleted
    if (updatedSchedules.length === 0) {
      setTimeLeft(0);
      setCurrentEventIndex(0);
    } else if (deletedIndex === currentEventIndex) {
      // If we deleted the current event, we're now at a new event at the same index (or previous if it was the last)
      const nextIndex = Math.min(currentEventIndex, updatedSchedules.length - 1);
      setCurrentEventIndex(nextIndex);
      setTimeLeft(updatedSchedules[nextIndex].duration);
    }
  };

  const updateSchedule = (id: string, title: string, durationInSeconds: number) => {
    if (pendingStart.current) return;
    const updatedSchedules = schedules.map((item) =>
      item.id === id ? { ...item, title, duration: durationInSeconds } : item
    );
    setSchedules(updatedSchedules);
    saveSchedulesToBackend(updatedSchedules);

    // Update timeLeft if the current event was modified
    const updatedItemIndex = schedules.findIndex(item => item.id === id);
    if (updatedItemIndex === currentEventIndex) {
      // Only update timeLeft if the timer is NOT running
      if (!isRunning) {
        setTimeLeft(durationInSeconds);
      }
    }
  };

  const reorderSchedules = (updatedSchedules: ScheduleItem[]) => {
    if (pendingStart.current) return;
    setSchedules(updatedSchedules);
    saveSchedulesToBackend(updatedSchedules);

    // Recalculate current index based on the event that was previously current
    // We'll use the ID to find its new position
    const currentEventId = schedules[currentEventIndex]?.id;
    if (currentEventId) {
      const newIndex = updatedSchedules.findIndex(item => item.id === currentEventId);
      if (newIndex !== -1) {
        setCurrentEventIndex(newIndex);
      }
    }
  };


  useEffect(() => {
    if (isExternalDisplay) return;
    console.log("Setting up timer listener.");
    let isMounted = true;

    const setupListener = async () => {
      const unlistenFn = await listen<TimerUpdate | number>("timer-update", (event) => {
        if (!isMounted) return;

        const update = event.payload;
        if (typeof update === "number") return;
        const previousStart = previousDuringStart.current;
        if (pendingStart.current && previousStart && update?.timerId === previousStart.timerId) {
          previousStart.tick = { seconds: update.seconds, completedAt: update.completedAt ?? null };
          return;
        }
        if (update?.timerId !== activeTimerId.current) return;
        const payload: number = update.seconds;
        if (pendingStart.current) {
          pendingTick.current = { seconds: payload, completedAt: update.completedAt ?? null };
          return;
        }
        console.log(`Listener Raw Payload Received: ${payload}`);

        // Use functional updates for isRunning and isTimeUp
        // to ensure we're working with the latest state values
        setIsRunning(currentIsRunning => {
          console.log(`Processing payload ${payload} with currentIsRunning: ${currentIsRunning}`);

          if (payload <= 0) {
            if (currentIsRunning) {
              setTimeLeft(0);
              setCompletedAt(update.completedAt ?? Date.now());
              // Timer reached 0 naturally while it was running
              console.log("Timer reached 0. Setting isTimeUp=true, isRunning=false.");
              // Set isTimeUp using its functional update form too for safety
              setIsTimeUp(true); // Set time up flag
              return false; // Stop running
            } else {
              // Timer received 0 but wasn't running (likely a reset signal)
              console.log("Timer at 0 but wasn't running. Ensuring isTimeUp=false.");
              // Ensure isTimeUp is false if we received 0 from a reset
              setIsTimeUp(false);
              return false; // Remain stopped
            }
          } else {
            setTimeLeft(payload);
            // Payload > 0 (timer is ticking down)
            if (currentIsRunning) {
              // Timer ticking normally, ensure isTimeUp is false
              console.log("Timer ticking > 0. Ensuring isTimeUp=false.");
              console.log({ timeLeft: payload });
              setIsTimeUp(false);
              return true; // Remain running
            } else {
              // Received > 0 but wasn't running. This is unusual.
              // Could happen if the start command was slightly delayed relative to the first tick.
              // For safety, let's assume it should be running now.
              console.warn(`Received payload ${payload} > 0 but timer wasn't marked as running. Setting isRunning=true.`);
              setIsTimeUp(false); // Ensure time up is false
              return true; // Start running
            }
          }
        });
      });
      return unlistenFn;
    };

    const cleanupPromise = setupListener();

    return () => {
      console.log("Cleaning up timer listener.");
      isMounted = false; // Set flag on unmount
      cleanupPromise.then(unlisten => unlisten()); // Detach listener
    };
    // No dependencies needed here, as we use functional update for isRunning check
  }, [isExternalDisplay]);

  useEffect(() => {
    if (isExternalDisplay) return;
    let intervalId: NodeJS.Timeout | null = null;

    if (isTimeUp && completedAt !== null) {
      const updateOvertime = () => setExtraTimeUsed(Math.max(0, Math.floor((Date.now() - completedAt) / 1000)));
      updateOvertime();
      intervalId = setInterval(() => {
        updateOvertime();
      }, 1000);
    }

    return () => {
      if (intervalId) {
        setExtraTimeUsed(0);
        clearInterval(intervalId);
      }
    };
  }, [isTimeUp, isExternalDisplay, completedAt]);

  const startMoment = useCallback(async (index: number, duration: number) => {
    if (pendingStart.current) return;
    pendingStart.current = true;
    pendingTick.current = null;
    setIsTimerPending(true);
    setTimerError(null);
    const previousTimerId = activeTimerId.current;
    previousDuringStart.current = { timerId: previousTimerId, tick: null };
    const nextTimerId = crypto.randomUUID();
    activeTimerId.current = nextTimerId;
    try {
      await invoke("start_timer", { seconds: duration, timerId: nextTimerId });
      const latestTick = pendingTick.current as { seconds: number; completedAt: number | null } | null;
      setTimerId(nextTimerId);
      setCurrentEventIndex(index);
      setExtraTimeUsed(0);
      setTimeLeft(latestTick?.seconds ?? duration);
      setCompletedAt(latestTick?.seconds === 0 ? latestTick.completedAt ?? Date.now() : null);
      setIsRunning(latestTick?.seconds !== 0);
      setIsTimeUp(latestTick?.seconds === 0);
    } catch (error) {
      activeTimerId.current = previousTimerId;
      const previousTick = previousDuringStart.current?.tick as { seconds: number; completedAt: number | null } | null;
      if (previousTick) {
        setTimeLeft(previousTick.seconds);
        setIsRunning(previousTick.seconds > 0);
        setIsTimeUp(previousTick.seconds === 0);
        setCompletedAt(previousTick.seconds === 0 ? previousTick.completedAt ?? Date.now() : null);
      }
      console.error("Failed to start timer:", error);
      setTimerError("Could not start the timer. Please try again.");
    } finally {
      pendingStart.current = false;
      pendingTick.current = null;
      previousDuringStart.current = null;
      setIsTimerPending(false);
    }
  }, []);

  // Handles starting the timer for the correct event (current or next)
  const handlePlay = useCallback(() => {
    if (isRunning) {
      // Already running, do nothing (or implement pause later if needed)
      return;
    }

    let eventIndexToStart = currentEventIndex;
    let durationToStart: number | undefined;

    console.log({ isTimeUp })
    // If the previous event just finished, move to the next one
    if (isTimeUp) {
      if (currentEventIndex < schedules.length - 1) {
        eventIndexToStart = currentEventIndex + 1;
        durationToStart = schedules[eventIndexToStart]?.duration;
        console.log(`Time was up. Starting next event index: ${eventIndexToStart}`);
      } else {
        console.log("Time up on last event, cannot start next.");
        // Optionally reset or show a final message
        alert("The order of service is complete!");
        //resetSchedule(); // Reset to beginning after acknowledging completion
        return; // Don't proceed to start timer
      }
    } else {
      // Otherwise, start/resume the currently selected event
      durationToStart = schedules[eventIndexToStart]?.duration;
      // If timeLeft is already set (e.g. after reset/initial load), use that, otherwise use full duration
      // This handles starting the very first event or starting after a reset correctly.
      durationToStart = timeLeft > 0 && !isTimeUp ? timeLeft : durationToStart;
      console.log(`Starting current event index: ${eventIndexToStart} with duration ${durationToStart}`);
    }


    if (durationToStart !== undefined && durationToStart > 0) {
      console.log(`Invoking start_timer for index ${eventIndexToStart}, duration ${durationToStart}`);
      void startMoment(eventIndexToStart, durationToStart);
    } else {
      console.warn("Attempted to start timer with invalid duration or no schedules.");
      setIsRunning(false);
      setIsTimeUp(false);
    }
  }, [currentEventIndex, schedules, isRunning, isTimeUp, timeLeft, startMoment]);

  // Reset Schedule Logic
  const resetSchedule = useCallback(async () => {
    if (pendingStart.current) return;
    console.log("App: Resetting schedule requested");
    pendingStart.current = true;
    pendingTick.current = null;
    setIsTimerPending(true);
    setTimerError(null);
    try {
      await invoke("reset_timer");
      activeTimerId.current = null;
      setTimerId(null);
      setCompletedAt(null);
      setExtraTimeUsed(0);
      setIsRunning(false);
      setIsTimeUp(false);
      setCurrentEventIndex(0);
      setTimeLeft(schedules[0]?.duration ?? 0);
    } catch (error) {
      const lastTick = pendingTick.current as { seconds: number; completedAt: number | null } | null;
      if (lastTick) {
        setTimeLeft(lastTick.seconds);
        setIsRunning(lastTick.seconds > 0);
        setIsTimeUp(lastTick.seconds === 0);
        setCompletedAt(lastTick.seconds === 0 ? lastTick.completedAt ?? Date.now() : null);
      }
      console.error("Failed to reset timer:", error);
      setTimerError("Could not reset the timer. Please try again.");
    } finally {
      pendingStart.current = false;
      pendingTick.current = null;
      setIsTimerPending(false);
    }
  }, [schedules]);

  const moveToNextEvent = useCallback(() => {
    console.log("App: moveToNextEvent called");
    if (currentEventIndex < schedules.length - 1) {
      const nextIndex = currentEventIndex + 1;
      const nextDuration = schedules[nextIndex]?.duration;

      if (nextDuration !== undefined && nextDuration > 0) {
        console.log(`App: Moving to index ${nextIndex}`);
        void startMoment(nextIndex, nextDuration);
      } else {
        console.warn(`App: Cannot move to next event, invalid duration for index ${nextIndex}`);
      }
    } else {
      console.log("App: Already at the last event.");
      // Optionally reset or show completion message
      alert("The final service moment is complete.");
      resetSchedule(); // Example: Reset after last event is skipped
    }
  }, [currentEventIndex, schedules, resetSchedule, startMoment]);

  // const startTimer = (duration?: number) => {
  //   const timeStart = schedules[currentEventIndex].duration;
  //   invoke("start_timer", { seconds: duration ?? timeStart });
  //   setIsRunning(true);
  // };

  // const moveToNextEvent = () => {
  //   setIsRunning(false);
  //   console.log("Current schedules:", schedules); // Add logging to debug
  //   console.log("Current index:", currentEventIndex);

  //   if (currentEventIndex < schedules.length - 1) {
  //     const nextIndex = currentEventIndex + 1;
  //     setCurrentEventIndex((prev) => prev + 1);

  //     setTimeLeft(schedules[nextIndex].duration);
  //     startTimer(schedules[nextIndex].duration);
  //   } else {

  //   }
  // };

  // const resetSchedule = () => {
  //   setIsRunning(false);
  //   setCurrentEventIndex(0);
  //   invoke("reset_timer")
  //   setTimeLeft(schedules[0].duration);
  // };


  // A newly created external window requests a full snapshot after its listener is ready.
  useEffect(() => {
    if (isExternalDisplay) return;
    let isMounted = true;
    const listener = listen('external-timer-ready', () => {
      if (isMounted) sendExternalSnapshot().catch(console.error);
    });
    return () => {
      isMounted = false;
      listener.then(unlisten => unlisten());
    };
  }, [isExternalDisplay, sendExternalSnapshot]);

  // Keep an already open display in sync when the schedule changes or is reopened.
  useEffect(() => {
    if (!isExternalDisplay && isLoaded) {
      // The external window may have survived a reload of the main window.
      sendExternalSnapshot().catch(() => {});
    }
  }, [currentEventIndex, schedules, isLoaded, isExternalTimerOpen, isExternalDisplay, timerId, sendExternalSnapshot]);


  // If this is the external timer window, render only the external display
  if (isExternalWindow || window.location.pathname === '/external-timer') {
    return (
      <BrowserRouter>
        <Routes>
          <Route path="*" element={<ExternalTimerDisplay />} />
        </Routes>
      </BrowserRouter>
    );
  }

  return (
    <BrowserRouter>
      <div className="app-shell">
        <Routes>

          <Route
            path="/"
            element={
              <ScheduleEntryPage
                currentEventIndex={currentEventIndex}
                schedules={schedules}
                addSchedule={addSchedule}
                deleteSchedule={deleteSchedule}
                updateSchedule={updateSchedule}
                reorderSchedules={reorderSchedules}
                isTimerPending={isTimerPending}
              />
            }
          />
          <Route
            path="/timer"
            element={
              <TimerPage
                schedules={schedules}
                currentEventIndex={currentEventIndex}
                extraTime={extraTimeUsed}
                timeLeft={timeLeft}
                isRunning={isRunning}
                isLoaded={isLoaded}
                isTimeUp={isTimeUp}
                handlePlay={handlePlay}
                resetSchedule={resetSchedule}
                moveToNextEvent={moveToNextEvent}
                isExternalTimerOpen={isExternalTimerOpen}
                onExternalTimerChange={setIsExternalTimerOpen}
                timerError={timerError}
                isTimerPending={isTimerPending}
              />
            }
          />
          <Route
            path="/external-timer"
            element={<ExternalTimerDisplay />}
          />
        </Routes>
      </div>
      <nav className="bottom-tabs" aria-label="Main navigation">
        <NavLink to="/" end className={({ isActive }) => `bottom-tab ${isActive ? 'is-active' : ''}`}>
          <CalendarBlank size={22} weight="regular" aria-hidden="true" />
          <span>Service</span>
        </NavLink>
        <NavLink to="/timer" className={({ isActive }) => `bottom-tab ${isActive ? 'is-active' : ''}`}>
          <Timer size={22} weight="regular" aria-hidden="true" />
          <span>Timer</span>
        </NavLink>
      </nav>
    </BrowserRouter>
  )
}

export default App
