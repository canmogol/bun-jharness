# Tests of the original that have no counterpart

| Test | Why |
| --- | --- |
| `AnswerSourceAndEventsTest.takeReturnsTheAnswerOnceThenNothing` | Who answered is part of the answer here, not kept beside it |
| `DenyListLineBreakTest.theGlobReadingMatchesTheJdksMatcher` | `compare/security` asks the JDK's matcher through the original's classes |
| `DescriptorSpawnTest.anUnsupportedPlatformIsNamed` | `Bun.spawn` hands descriptors on by itself on every system we build for; there is no table of platforms |
| `DescriptorSpawnTest.aChildThatCantBeTrackedIsKilled` | Bun starts and tracks a child in one step |
