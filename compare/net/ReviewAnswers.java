package dev.jharness.net.review;

import com.fasterxml.jackson.databind.JsonNode;

/** The original's answers about package review; null for a question of another kind. */
public final class ReviewAnswers {
    public static String answer(JsonNode q) throws Exception {
        return switch (q.get("kind").asText()) {
            default -> null;
        };
    }
}
