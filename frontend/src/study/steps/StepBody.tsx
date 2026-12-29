import type { ReactNode } from "react";

import { MatchStep, OrderStep, SentenceStep } from "./Arrange";
import { ChoiceStep, SpotStep, WorkedStep } from "./Choose";
import type { StepProps } from "./parts";
import { DoStep, NotesStep } from "./Play";
import { BarsStep, LineStep, NumberStep } from "./Sums";
import { TeachStep, WordsStep } from "./Words";
import { CodeStep, ExploreStep, ReadStep } from "./Work";

/* One renderer per kind. Sending, hints and feedback belong to the lesson. */

export function StepBody(props: StepProps & { onTurn: (text: string) => void; turning: boolean; turnError: string | null }): ReactNode {
  const { onTurn, turning, turnError, ...rest } = props;
  const as = <T,>() => rest as unknown as T;
  switch (props.step.kind) {
    case "explain":
      return <ReadStep {...as<StepProps<"explain">>()} />;
    case "predict":
    case "mcq":
      return <ChoiceStep {...as<StepProps<"mcq">>()} />;
    case "spot_error":
      return <SpotStep {...as<StepProps<"spot_error">>()} />;
    case "worked_example":
      return <WorkedStep {...as<StepProps<"worked_example">>()} />;
    case "order_steps":
      return <OrderStep {...as<StepProps<"order_steps">>()} />;
    case "match_pairs":
      return <MatchStep {...as<StepProps<"match_pairs">>()} />;
    case "build_sentence":
      return <SentenceStep {...as<StepProps<"build_sentence">>()} />;
    case "number":
      return <NumberStep {...as<StepProps<"number">>()} />;
    case "bars":
      return <BarsStep {...as<StepProps<"bars">>()} />;
    case "number_line":
      return <LineStep {...as<StepProps<"number_line">>()} />;
    case "tap_notes":
      return <NotesStep {...as<StepProps<"tap_notes">>()} />;
    case "do_it":
      return <DoStep {...as<StepProps<"do_it">>()} />;
    case "explain_back":
    case "scenario":
    case "capstone":
      return <WordsStep {...as<StepProps<"explain_back">>()} />;
    case "teach_student":
      return <TeachStep {...as<StepProps<"teach_student">>()} onTurn={onTurn} turning={turning} turnError={turnError} />;
    case "explore":
      return <ExploreStep {...as<StepProps<"explore">>()} />;
    case "write_code":
      return <CodeStep {...as<StepProps<"write_code">>()} />;
    default:
      return <p className="text-[var(--text-muted)]">This kind of step can't be shown here yet. Update Promptly, or go on.</p>;
  }
}
