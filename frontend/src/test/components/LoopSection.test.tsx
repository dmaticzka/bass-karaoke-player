import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { LoopSection } from "../../components/LoopSection";
import { usePlayerStore } from "../../store/playerStore";

function resetStore() {
  usePlayerStore.setState({
    duration: 120,
    loopEnabled: false,
    loopStart: null,
    loopEnd: null,
    loopHistory: [],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStore();
});

const defaultProps = {
  onLoopToggle: vi.fn(),
  onLoopSetA: vi.fn(),
  onLoopSetB: vi.fn(),
  onLoopClear: vi.fn(),
  onLoopClearA: vi.fn(),
  onLoopClearB: vi.fn(),
  onLoopSetAValue: vi.fn(),
  onLoopSetBValue: vi.fn(),
  onLoopAdjustA: vi.fn(),
  onLoopAdjustB: vi.fn(),
  onLoopShift: vi.fn(),
  onAddCurrentToHistory: vi.fn(),
  onRemoveCurrentInterval: vi.fn(),
  onRestoreHistoryItem: vi.fn(),
  onRemoveHistoryItem: vi.fn(),
  onClearLoopHistory: vi.fn(),
  onRenameHistoryItem: vi.fn(),
};

describe("LoopSection", () => {
  it("calls onLoopToggle when loop toggle button is clicked", () => {
    const onLoopToggle = vi.fn();
    render(<LoopSection {...defaultProps} onLoopToggle={onLoopToggle} />);
    fireEvent.click(screen.getByTitle("Toggle A-B loop"));
    expect(onLoopToggle).toHaveBeenCalledTimes(1);
  });

  it("loop A/B/Clear buttons are disabled when loop is not enabled", () => {
    render(<LoopSection {...defaultProps} />);
    expect(screen.getByRole("button", { name: "Set A" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Set B" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear A" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear B" })).toBeDisabled();
  });

  it("loop A/B/Clear buttons are enabled when loop is enabled", () => {
    usePlayerStore.setState({ loopEnabled: true, loopStart: 0, loopEnd: 60 });
    render(<LoopSection {...defaultProps} />);
    expect(screen.getByRole("button", { name: "Set A" })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Set B" })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear" })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear A" })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear B" })).not.toBeDisabled();
  });

  it("shows A and B times in the slider row labels when loop is active", () => {
    usePlayerStore.setState({ loopEnabled: true, loopStart: 10, loopEnd: 50 });
    render(<LoopSection {...defaultProps} />);
    expect(screen.getByText("A: 0:10")).toBeInTheDocument();
    expect(screen.getByText("B: 0:50")).toBeInTheDocument();
  });

  it("calls onLoopClearA when Clear A button is clicked (loop enabled)", () => {
    usePlayerStore.setState({ loopEnabled: true, loopStart: 10, loopEnd: 60 });
    const onLoopClearA = vi.fn();
    render(<LoopSection {...defaultProps} onLoopClearA={onLoopClearA} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear A" }));
    expect(onLoopClearA).toHaveBeenCalledTimes(1);
  });

  it("calls onLoopClearB when Clear B button is clicked (loop enabled)", () => {
    usePlayerStore.setState({ loopEnabled: true, loopStart: 10, loopEnd: 60 });
    const onLoopClearB = vi.fn();
    render(<LoopSection {...defaultProps} onLoopClearB={onLoopClearB} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear B" }));
    expect(onLoopClearB).toHaveBeenCalledTimes(1);
  });

  it("calls onLoopSetAValue when A slider changes (loop enabled)", () => {
    usePlayerStore.setState({ loopEnabled: true, loopStart: 0, loopEnd: 120 });
    const onLoopSetAValue = vi.fn();
    render(<LoopSection {...defaultProps} onLoopSetAValue={onLoopSetAValue} />);
    const slider = screen.getByRole("slider", { name: "Loop start (A point)" });
    fireEvent.change(slider, { target: { value: "30" } });
    expect(onLoopSetAValue).toHaveBeenCalledWith(30);
  });

  it("calls onLoopSetBValue when B slider changes (loop enabled)", () => {
    usePlayerStore.setState({ loopEnabled: true, loopStart: 0, loopEnd: 120 });
    const onLoopSetBValue = vi.fn();
    render(<LoopSection {...defaultProps} onLoopSetBValue={onLoopSetBValue} />);
    const slider = screen.getByRole("slider", { name: "Loop end (B point)" });
    fireEvent.change(slider, { target: { value: "90" } });
    expect(onLoopSetBValue).toHaveBeenCalledWith(90);
  });

  it("A/B sliders are disabled when loop is not enabled", () => {
    render(<LoopSection {...defaultProps} />);
    expect(screen.getByRole("slider", { name: "Loop start (A point)" })).toBeDisabled();
    expect(screen.getByRole("slider", { name: "Loop end (B point)" })).toBeDisabled();
  });

  it("A/B sliders are enabled when loop is enabled", () => {
    usePlayerStore.setState({ loopEnabled: true, loopStart: 0, loopEnd: 60 });
    render(<LoopSection {...defaultProps} />);
    expect(screen.getByRole("slider", { name: "Loop start (A point)" })).not.toBeDisabled();
    expect(screen.getByRole("slider", { name: "Loop end (B point)" })).not.toBeDisabled();
  });

  it("calls onLoopAdjustA(-10) when A -10s button clicked (loop enabled)", () => {
    usePlayerStore.setState({ loopEnabled: true, loopStart: 30, loopEnd: 90 });
    const onLoopAdjustA = vi.fn();
    render(<LoopSection {...defaultProps} onLoopAdjustA={onLoopAdjustA} />);
    fireEvent.click(screen.getByRole("button", { name: "Move A point -10 seconds" }));
    expect(onLoopAdjustA).toHaveBeenCalledWith(-10);
  });

  it("calls onLoopAdjustB(+5) when B +5s button clicked (loop enabled)", () => {
    usePlayerStore.setState({ loopEnabled: true, loopStart: 0, loopEnd: 60 });
    const onLoopAdjustB = vi.fn();
    render(<LoopSection {...defaultProps} onLoopAdjustB={onLoopAdjustB} />);
    fireEvent.click(screen.getByRole("button", { name: "Move B point +5 seconds" }));
    expect(onLoopAdjustB).toHaveBeenCalledWith(5);
  });

  it("A<B<Ω button is disabled when loop is not enabled", () => {
    render(<LoopSection {...defaultProps} />);
    expect(document.querySelector("#loop-shift-btn")).toBeDisabled();
  });

  it("A<B<Ω button is enabled when loop is enabled", () => {
    usePlayerStore.setState({ loopEnabled: true, loopStart: 10, loopEnd: 40 });
    render(<LoopSection {...defaultProps} />);
    expect(document.querySelector("#loop-shift-btn")).not.toBeDisabled();
  });

  it("calls onLoopShift when A<B<Ω button is clicked (loop enabled)", () => {
    usePlayerStore.setState({ loopEnabled: true, loopStart: 10, loopEnd: 40 });
    const onLoopShift = vi.fn();
    render(<LoopSection {...defaultProps} onLoopShift={onLoopShift} />);
    fireEvent.click(document.querySelector("#loop-shift-btn")!);
    expect(onLoopShift).toHaveBeenCalledTimes(1);
  });

  describe("AB Loop collapsible header", () => {
    it("renders a collapsible-header wrapping the AB Loop title", () => {
      render(<LoopSection {...defaultProps} />);
      expect(document.querySelector(".collapsible-header")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "AB Loop" })).toBeInTheDocument();
    });

    it("AB loop body is expanded by default", () => {
      render(<LoopSection {...defaultProps} />);
      expect(document.querySelector(".collapsible-body.expanded")).toBeInTheDocument();
    });

    it("clicking the AB Loop collapsible header collapses the loop body", () => {
      render(<LoopSection {...defaultProps} />);
      fireEvent.click(document.querySelector(".collapsible-header")!);
      expect(document.querySelector(".collapsible-body.collapsed")).toBeInTheDocument();
    });

    it("clicking the AB Loop collapsible header again expands the loop body", () => {
      render(<LoopSection {...defaultProps} />);
      const header = document.querySelector(".collapsible-header")!;
      fireEvent.click(header);
      fireEvent.click(header);
      expect(document.querySelector(".collapsible-body.expanded")).toBeInTheDocument();
    });

    it("toggle button has aria-label 'Collapse AB loop' when expanded", () => {
      render(<LoopSection {...defaultProps} />);
      expect(document.querySelector(".collapsible-toggle")).toHaveAttribute(
        "aria-label",
        "Collapse AB loop",
      );
    });

    it("toggle button has aria-label 'Expand AB loop' when collapsed", () => {
      render(<LoopSection {...defaultProps} />);
      fireEvent.click(document.querySelector(".collapsible-header")!);
      expect(document.querySelector(".collapsible-toggle")).toHaveAttribute(
        "aria-label",
        "Expand AB loop",
      );
    });
  });

  describe("named loop intervals", () => {
    const startRename = (props: Partial<typeof defaultProps> = {}) => {
      usePlayerStore.setState({ loopHistory: [{ a: 10, b: 50 }] });
      render(<LoopSection {...defaultProps} {...props} />);
      fireEvent.click(screen.getByRole("button", { name: "Rename interval 1" }));
      return screen.getByRole("textbox", { name: "Name for interval 1" });
    };

    it("shows the name of a named interval", () => {
      usePlayerStore.setState({ loopHistory: [{ a: 10, b: 50, name: "Chorus" }] });
      render(<LoopSection {...defaultProps} />);
      expect(screen.getByText("Chorus")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Restore interval 1: Chorus" })).toBeInTheDocument();
    });

    it("places the name after the time range", () => {
      usePlayerStore.setState({ loopHistory: [{ a: 10, b: 50, name: "Chorus" }] });
      render(<LoopSection {...defaultProps} />);
      const range = document.querySelector("#loop-history-item-0 .loop-history-restore")!;
      expect(range.nextElementSibling).toHaveTextContent("Chorus");
    });

    it("saves the trimmed name on Enter without restoring the interval", () => {
      const onRenameHistoryItem = vi.fn();
      const onRestoreHistoryItem = vi.fn();
      const input = startRename({ onRenameHistoryItem, onRestoreHistoryItem });
      fireEvent.click(input);
      fireEvent.keyDown(input, { key: " " });
      fireEvent.change(input, { target: { value: "  Bridge riff " } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(onRenameHistoryItem).toHaveBeenCalledExactlyOnceWith(0, "Bridge riff");
      expect(onRestoreHistoryItem).not.toHaveBeenCalled();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    });

    it("saves the name when the input loses focus", () => {
      const onRenameHistoryItem = vi.fn();
      const input = startRename({ onRenameHistoryItem });
      fireEvent.change(input, { target: { value: "Solo" } });
      fireEvent.blur(input);
      expect(onRenameHistoryItem).toHaveBeenCalledExactlyOnceWith(0, "Solo");
    });

    it("discards the edit on Escape", () => {
      const onRenameHistoryItem = vi.fn();
      const input = startRename({ onRenameHistoryItem });
      fireEvent.change(input, { target: { value: "Solo" } });
      fireEvent.keyDown(input, { key: "Escape" });
      expect(onRenameHistoryItem).not.toHaveBeenCalled();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    });

    it.each(["Enter", "Escape"])("returns focus to the rename button after %s", (key) => {
      const input = startRename();
      fireEvent.keyDown(input, { key });
      expect(screen.getByRole("button", { name: "Rename interval 1" })).toHaveFocus();
    });

    it("does not restore when a click that started during editing lands on the row", () => {
      const onRestoreHistoryItem = vi.fn();
      const input = startRename({ onRestoreHistoryItem });
      const row = screen.getByRole("button", { name: "Restore interval 1" });
      fireEvent.mouseDown(input);
      fireEvent.click(row);
      fireEvent.mouseDown(row);
      fireEvent.blur(input);
      fireEvent.click(row);
      expect(onRestoreHistoryItem).not.toHaveBeenCalled();

      fireEvent.mouseDown(row);
      fireEvent.click(row);
      expect(onRestoreHistoryItem).toHaveBeenCalledExactlyOnceWith(0);
    });

    it("does not restore the interval when Enter is pressed on the rename button", () => {
      const onRestoreHistoryItem = vi.fn();
      usePlayerStore.setState({ loopHistory: [{ a: 10, b: 50 }] });
      render(<LoopSection {...defaultProps} onRestoreHistoryItem={onRestoreHistoryItem} />);
      fireEvent.keyDown(screen.getByRole("button", { name: "Rename interval 1" }), { key: "Enter" });
      expect(onRestoreHistoryItem).not.toHaveBeenCalled();
    });
  });
});
