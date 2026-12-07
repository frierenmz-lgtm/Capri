import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Message, MessageContent } from "@/components/ai-elements/message";

// Assistant replies render in a bubble, same shape as the user's bubble
// (2026-12-07: Frieren chose bubbles for Capri too, WhatsApp-style).
describe("Message bubbles", () => {
  it("gives assistant messages a muted bubble", () => {
    render(
      <Message from="assistant">
        <MessageContent>Hola, soy Capri.</MessageContent>
      </Message>,
    );

    const content = screen.getByText("Hola, soy Capri.");
    expect(content).toHaveClass("group-[.is-assistant]:rounded-lg");
    expect(content).toHaveClass("group-[.is-assistant]:bg-muted");
    expect(content).toHaveClass("group-[.is-assistant]:px-4");
    expect(content).toHaveClass("group-[.is-assistant]:py-3");
  });

  it("keeps the user bubble on primary", () => {
    render(
      <Message from="user">
        <MessageContent>Hola, Capri.</MessageContent>
      </Message>,
    );

    const content = screen.getByText("Hola, Capri.");
    expect(content).toHaveClass("group-[.is-user]:rounded-lg");
    expect(content).toHaveClass("group-[.is-user]:bg-primary");
    expect(content).toHaveClass("group-[.is-user]:px-4");
    expect(content).toHaveClass("group-[.is-user]:py-3");
  });
});
