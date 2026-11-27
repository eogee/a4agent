import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { apiGet } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { STATUS_KEYS, isActiveStatus } from "./logic";
import type { TaskItem } from "./types";

interface TaskContextValue {
  tasks: TaskItem[];
  loading: boolean;
  error: string;
  ensureStarted: () => void;
  refresh: () => Promise<void>;
}

const TaskContext = createContext<TaskContextValue | null>(null);

export function TaskProvider({ children }: { children: ReactNode }) {
  const { t, fmt } = useI18n();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [started, setStarted] = useState(false);
  const startedRef = useRef(false);
  const initializedRef = useRef(false);
  const previousRef = useRef<Map<number, TaskItem>>(new Map());

  const applyTasks = useCallback(
    (next: TaskItem[]) => {
      const previous = previousRef.current;
      if (initializedRef.current) {
        next.forEach((task) => {
          const before = previous.get(task.id);
          if (before && isActiveStatus(before.status) && !isActiveStatus(task.status)) {
            const message = fmt("任务 #{0}：{1}", task.id, t(STATUS_KEYS[task.status] ?? task.status));
            if (task.status === "success") toast.success(message);
            else if (task.status === "cancelled") toast(message);
            else toast.error(message);
          }
        });
      }
      initializedRef.current = true;
      previousRef.current = new Map(next.map((task) => [task.id, task]));
      setTasks(next);
    },
    [fmt, t],
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await apiGet<TaskItem[]>("/tasks?limit=50");
      applyTasks(next);
      setError("");
    } catch (err) {
      setError(errorMessage(err, fmt));
    } finally {
      setLoading(false);
    }
  }, [applyTasks, fmt]);

  const ensureStarted = useCallback(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    setStarted(true);
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!started) return;
    const hasActive = tasks.some((task) => isActiveStatus(task.status));
    if (!hasActive) return;
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [started, tasks, refresh]);

  const value = useMemo<TaskContextValue>(
    () => ({ tasks, loading, error, ensureStarted, refresh }),
    [tasks, loading, error, ensureStarted, refresh],
  );

  return <TaskContext.Provider value={value}>{children}</TaskContext.Provider>;
}

export function useTasks(): TaskContextValue {
  const value = useContext(TaskContext);
  if (!value) throw new Error("useTasks must be used inside TaskProvider");
  return value;
}
