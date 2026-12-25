package dev.jharness.lsp;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/** A whole session with the fake language server: steps, renames, imports, actions; what the host says and everything the server got. */
final class Sessions {
    interface Step {
        String run() throws Exception;
    }

    static String tried(Step s) throws Exception {
        try {
            return s.run();
        } catch (CodeEdits.Failed | WorkspaceEdits.Refused e) {
            return e.getClass().getSimpleName() + ": " + e.getMessage();
        }
    }

    static String text(CodeEdits.Edit e) {
        return e.op() + "|" + e.server() + "|" + e.title() + "|" + e.commandName() + "|" + e.commandTitle() + "|" + e.unchanged() + "|" + e.note() + "|"
                + Answers.text(e.plan());
    }

    static Integer number(JsonNode q, String name) {
        return q.hasNonNull(name) ? q.get(name).asInt() : null;
    }

    static String run(JsonNode q) throws Exception {
        Path base = Path.of(q.get("base").asText());
        Path ws = base.resolve("ws");
        EventBus bus = new EventBus("s-compare");
        Origin main = Origin.main(1);
        StringBuilder out = new StringBuilder();
        bus.subscribe(e -> {
            if (e.type().equals("code.refused") || e.type().equals("lsp.diagnostics") || e.type().equals("lsp.stopped")) {
                var b = e.body().deepCopy();
                ((com.fasterxml.jackson.databind.node.ObjectNode) b).remove(List.of("waitedMs", "durationMs"));
                synchronized (out) {
                    out.append("\n! ").append(e.type()).append(" ").append(Json.write(b));
                }
            }
        });
        try (LanguageServers l = new LanguageServers(
                Settings.parse(q.get("settings").asText(), "test").languageServers(),
                Answers.runner(bus, ws, base.resolve("tmp"), base.resolve("home")),
                ws, base.resolve("home"), true, bus, () -> main, p -> !p.toString().contains("secret"))) {
            for (JsonNode s : q.get("steps")) {
                String file = s.path("file").asText();
                Path f = ws.resolve(file);
                String r = tried(() -> switch (s.get("do").asText()) {
                    case "write" -> {
                        l.beginStep("main");
                        Files.createDirectories(f.getParent());
                        Files.writeString(f, s.get("text").asText());
                        bus.publish(main, "file.changed", Json.object().put("path", file).put("diff", ""));
                        yield l.afterStep(main, 1, () -> false);
                    }
                    case "rename" -> text(l.code().rename(
                            f, number(s, "line"), number(s, "column"), s.path("symbol").asText(null), s.get("to").asText(),
                            w -> new CodeEdits.Uses(
                                    java.util.stream.StreamSupport.stream(s.get("uses").spliterator(), false).map(u -> ws.resolve(u.asText())).toList(),
                                    List.of(), s.get("complete").asBoolean(), List.of())));
                    case "imports" -> text(l.code().organizeImports(f));
                    case "actions" -> {
                        StringBuilder all = new StringBuilder();
                        JsonNode a = l.code().actions(f, s.get("line").asInt(), number(s, "column"), number(s, "endLine"), number(s, "endColumn"), null);
                        all.append(Json.write(a));
                        for (JsonNode x : a.get("actions")) {
                            String done = tried(() -> {
                                CodeEdits.Edit e = l.code().action(x.get("id").asText());
                                if (e.commandName() == null) {
                                    return text(e);
                                }
                                CodeEdits.CommandResult c = l.code().runCommand(e, w -> {
                                    try {
                                        String planned = Answers.text(l.code().plan(e, w));
                                        all.append("\nasked ").append(planned);
                                        return Json.object().put("applied", true);
                                    } catch (WorkspaceEdits.Refused no) {
                                        return LspConnection.refusedEdit(no.getMessage());
                                    }
                                });
                                return text(e) + "|" + c.applyEdits() + "|" + c.result();
                            });
                            all.append("\n").append(done);
                        }
                        yield all.toString();
                    }
                    default -> String.join("\n", l.describe()).replaceAll("\\d\\d:\\d\\d:\\d\\d", "TIME");
                });
                synchronized (out) {
                    out.append("\n# ").append(s.get("do").asText()).append(": ").append(r);
                }
            }
        }
        return out + "\n" + Files.readString(ws.resolve("got.log"));
    }
}
