## Why do we create a harness? Why is it worth the time, instead of just asking AI to fix the bug directly?

A harness is useful because it lets us reliably reproduce the bug with specific timing. AI (and us) can then see the exact sequence of events and logs that cause the issue. Being able to consistently trigger the problem makes debugging much more efficient than guessing or relying on random failures.

---

## Why is isolation important? Why does the harness drive the failing code path under controlled conditions instead of running the full app and hoping the bug fires?

Isolation is important because it lets us focus only on the interaction that causes the bug. Running the full app introduces many unrelated behaviors that make the issue harder to reproduce. By controlling the conditions, we enforce consistency when triggering the race condition.

---

## How does modular design help in debugging? This bug had a clear seam between "save" and "publish." How would the debugging have been different if the same logic were buried in a 500-line monolithic handler with no clear boundaries?

Modular design makes it easier to see how responsibilities are split between different parts of the system. That made it much easier to identify and isolate the race condition in this case. In a monolithic handler, it would be harder both because of reduced separation of concerns and because the code would be harder to read and reason about.

---

## On the review:

### What kinds of problems with a fix can a code review catch that an automated test cannot? Be specific — name a category of issue.

Tests mainly verify correct output, but code reviews can evaluate the system as a whole. They can catch design issues, architectural problems, and semantic misunderstandings that tests do not explicitly check for.

---

### Quote from your review + reflection

One part of the review that stood out to me was the “Cleaner alternative approaches (senior pushback)” section, such as:

- Single serialization queue  
- Chain of promises / `saveChain`  
- Monotonic version / generation counter  
- Cancel or generation-guard timers  

It was interesting because it shows different ways the system could be designed more robustly. Even though the review did not suggest direct fixes, it gave a broader perspective on how the design could scale or be improved.

One downside is that the AI reviewer treated the system a bit too like a real-world production system. I should have clarified in the prompt that this was a simplified assignment, so the feedback could have been more grounded and focused.