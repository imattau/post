import { Suspense } from "react";
import CalendarWorkspace from "./_components/CalendarWorkspace";

export default function CalendarPage() {
  return (
    <Suspense>
      <CalendarWorkspace />
    </Suspense>
  );
}
