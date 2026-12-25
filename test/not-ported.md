# Tests of the original that have no counterpart

| Test | Why |
| --- | --- |
| `AnswerSourceAndEventsTest.takeReturnsTheAnswerOnceThenNothing` | Who answered is part of the answer here, not kept beside it |
| `DenyListLineBreakTest.theGlobReadingMatchesTheJdksMatcher` | `compare/security` asks the JDK's matcher through the original's classes |
| `AgentIsolateTest.memoryProtectionSettings` | Memory protection keys guard isolates in one process; there are none here (D-301) |
| `AgentIsolateTest.limitNames` | The host names the limits itself, so no message of an engine is read |
| `WatchdogTest.escalatesWhenClosingDoesNotStopTheRun`, `WatchdogTest.stopsEscalatingWhenEngineCloseWorks`, `WatchdogTest.finishedRunsAreNotTouched` | There is nothing to escalate to: a run is stopped by killing its process, which always works |
