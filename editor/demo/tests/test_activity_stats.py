from activity_stats import average_minutes, total_minutes

def test_total():
    assert total_minutes([10, 20, 30]) == 60

def test_empty_average():
    assert average_minutes([]) == 0.0

def test_average():
    assert average_minutes([10, 20, 30]) == 20.0
