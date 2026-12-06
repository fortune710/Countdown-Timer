import { useEffect, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { cn, convertSecondsToMinutes } from "@/lib/utils";

interface ScheduleItem {
    title: string;
    duration: number;
    id?: string;
}

interface TimerUpdate {
    timerId: string;
    seconds: number;
    completedAt: number | null;
}

interface ScheduleSnapshot {
    currentEventIndex: number;
    schedules: ScheduleItem[];
    timeLeft: number;
    isRunning: boolean;
    isTimeUp: boolean;
    extraTimeUsed: number;
    timerId: string | null;
    revision: number;
    sessionId: string;
    completedAt: number | null;
}

/**
 * A minimal, fullscreen timer display designed for the external monitor.
 * No navigation, no controls — just the event title and countdown.
 */
export default function ExternalTimerDisplay() {
    const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
    const [currentEventIndex, setCurrentEventIndex] = useState(0);
    const [timeLeft, setTimeLeft] = useState(0);
    const [isTimeUp, setIsTimeUp] = useState(false);
    const [, setIsRunning] = useState(false);
    const [extraTimeUsed, setExtraTimeUsed] = useState(0);
    const [completedAt, setCompletedAt] = useState<number | null>(null);
    const activeTimerId = useRef<string | null>(null);
    const latestRevision = useRef(0);
    const currentSession = useRef<string | null>(null);
    const replacedSessions = useRef(new Set<string>());
    const latestTicks = useRef(new Map<string, { seconds: number; completedAt: number | null }>());

    // Listen for timer-update events (same as main window)
    useEffect(() => {
        let isMounted = true;

        const setupListener = async () => {
            const unlistenFn = await listen<TimerUpdate | number>("timer-update", (event) => {
                if (!isMounted) return;
                const update = event.payload;
                if (typeof update !== "object" || !update?.timerId) return;
                const previous = latestTicks.current.get(update.timerId);
                if (previous !== undefined && update.seconds > previous.seconds) return;
                latestTicks.current.set(update.timerId, { seconds: update.seconds, completedAt: update.completedAt ?? null });
                if (update.timerId !== activeTimerId.current) return;
                const payload = update.seconds;
                setTimeLeft(payload);

                setIsRunning((currentIsRunning) => {
                    if (payload <= 0) {
                        if (currentIsRunning) {
                            setCompletedAt(update.completedAt ?? Date.now());
                            setIsTimeUp(true);
                            return false;
                        } else {
                            setIsTimeUp(false);
                            return false;
                        }
                    } else {
                        setCompletedAt(null);
                        setIsTimeUp(false);
                        return true;
                    }
                });
            });
            return unlistenFn;
        };

        const cleanupPromise = setupListener();
        return () => {
            isMounted = false;
            cleanupPromise.then((unlisten) => unlisten());
        };
    }, []);

    // Listen for schedule-update events to sync current event info
    useEffect(() => {
        let isMounted = true;

        const setupListener = async () => {
            const unlistenFn = await listen<ScheduleSnapshot>("schedule-update", (event) => {
                if (!isMounted) return;
                const payload = event.payload;
                if (replacedSessions.current.has(payload.sessionId)) return;
                if (currentSession.current !== payload.sessionId) {
                    if (currentSession.current !== null) replacedSessions.current.add(currentSession.current);
                    currentSession.current = payload.sessionId;
                    latestRevision.current = 0;
                }
                if (payload.revision <= latestRevision.current) return;
                latestRevision.current = payload.revision;
                activeTimerId.current = payload.timerId;
                setSchedules(payload.schedules);
                setCurrentEventIndex(payload.currentEventIndex);
                const tick = payload.timerId ? latestTicks.current.get(payload.timerId) : undefined;
                const useTick = tick !== undefined && tick.seconds <= payload.timeLeft;
                setTimeLeft(useTick ? tick.seconds : payload.timeLeft);
                setIsRunning(useTick ? tick.seconds > 0 : payload.isRunning);
                setIsTimeUp(useTick ? tick.seconds === 0 : payload.isTimeUp);
                setCompletedAt(useTick && tick.seconds === 0 ? tick.completedAt ?? payload.completedAt ?? Date.now() : payload.completedAt ?? null);
                setExtraTimeUsed(payload.extraTimeUsed);
            });
            emitTo('main', 'external-timer-ready').catch(console.error);
            return unlistenFn;
        };

        const cleanupPromise = setupListener();
        return () => {
            isMounted = false;
            cleanupPromise.then((unlisten) => unlisten());
        };
    }, []);

    // Extra time counter
    useEffect(() => {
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
    }, [isTimeUp, completedAt]);

    const currentEvent = schedules[currentEventIndex];
    const displayTitle = currentEvent?.title || "Service moment";
    const canStartNext = currentEventIndex < schedules.length - 1;

    return (
        <main className="external-display">
            <div className="external-display-content">
                <div className="external-eyebrow">CURRENT MOMENT</div>
                <h1 className="external-title">{displayTitle}</h1>
                <div className={cn("external-countdown", (isTimeUp || (timeLeft <= 300 && timeLeft > 0)) && "is-urgent", isTimeUp && extraTimeUsed <= 5 && "is-time-up")} role="timer" aria-live="off">
                    {isTimeUp && extraTimeUsed > 5 ? `-${convertSecondsToMinutes(extraTimeUsed)}` : isTimeUp ? "TIME UP" : convertSecondsToMinutes(timeLeft)}
                </div>
                <div className="external-next">
                    <span>NEXT IN SERVICE</span>
                    <p>{canStartNext ? schedules[currentEventIndex + 1]?.title : "Service complete"}</p>
                </div>
            </div>
        </main>
    );
}
