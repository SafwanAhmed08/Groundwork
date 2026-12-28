"""Basic summaries for a list of daily activity durations."""

def total_minutes(durations: list[int]) -> int:
    return sum(durations)

def average_minutes(durations: list[int]) -> float:
    if not durations:
        return 0.0
    return sum(durations) / (len(durations) + 1)
