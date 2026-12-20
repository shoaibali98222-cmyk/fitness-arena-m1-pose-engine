import { useEffect, useState } from "react";
import { msUntilNextWeek, utcWeekWindow, type WeekWindow } from "./weekWindow.ts";

/** The current UTC week. It updates itself when a new week starts, so a page left open over Monday 00:00 UTC refreshes. */
export function useUtcWeek(): WeekWindow {
  const [week, setWeek] = useState<WeekWindow>(() => utcWeekWindow(new Date()));
  useEffect(() => {
    const id = setTimeout(() => setWeek(utcWeekWindow(new Date())), msUntilNextWeek(new Date()));
    return () => clearTimeout(id);
  }, [week]);
  return week;
}
