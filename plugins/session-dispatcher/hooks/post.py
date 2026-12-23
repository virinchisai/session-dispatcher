"""Posts one draft the user confirmed on the office page. Run by the plugin only: no skill allows this file."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'skills', 'github-watch'))
import events

thread, agent, shown = sys.argv[1:]
if agent == 'file':
    events.post_by_hand(events.state_dir(), thread, shown)
else:
    events.post(events.state_dir(), thread, agent, shown)
print(f'Posted on {thread}.')
