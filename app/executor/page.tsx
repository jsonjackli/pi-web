import { Suspense } from "react";
import { ExecutorWorkbench } from "@/components/executor/ExecutorWorkbench";

export default function ExecutorPage() {
  return (
    <Suspense>
      <ExecutorWorkbench />
    </Suspense>
  );
}

