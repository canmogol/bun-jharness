package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;

/** The original's answers about package forge; null for a question of another kind. */
public final class ForgeAnswers {
    public static String answer(JsonNode q) throws Exception {
        return switch (q.get("kind").asText()) {
            default -> null;
        };
    }
}
