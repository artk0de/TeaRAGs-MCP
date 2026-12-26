---
when:
  - a method call on a variable of unknown type has to point somewhere
  - a call on a library object is linked to an unrelated class of the project
  - link method calls on objects for a new programming language
  - improve call resolution recall for obj.save() when the type of obj is
    unknown
  - callers of our get or save method include hundreds of plain library calls
when_on_review:
  - the diff adds or changes a resolver branch that picks a target by the name
    of the called member
  - the diff changes a globalShortName strategy or another fallback at the end
    of a resolution chain
  - the diff changes what a resolver returns for several candidates or for a
    receiver without a known type
  - the diff adds or changes an implementation of targetsUndecidable
what:
  Return no edge when nothing proves the receiver's type; never link a call with
  a receiver on the strength of a matching method name alone
tags: [language, call_graph, resolver]
paths:
  - "src/core/domains/language/**"
---

# Decline a call target you cannot prove

A name that is unique in the project is not evidence. The real target may be a
library method the project does not contain.

1. Accept a candidate only when something ties it to the receiver: a typed
   binding, an import, a constructor call, the enclosing class or its ancestors.
2. With no such tie return the decision that ends the chain without an edge.
   `kernel/resolver-chain.ts` defines the possible results.
3. A bare call (no receiver) may use the unique project-wide name, and only when
   there is exactly one.
4. Known type, but neither it nor its ancestors declare the member: that is a
   miss, not a reason to try the bare name.
5. Several proven candidates go to dispatch narrowing
   (`kernel/dispatch-narrowing.ts`), which lowers the confidence or drops the
   fan above the cap. Do not pick the first one.

Wrong edges found this way: `reader.get(ip)` on a database reader fanned out to
15 project methods called `get` (7xxqd); a job class resolved to a same-named
method of an unrelated class (q1g6s.10); every receiver edge from the JavaScript
name fallback was invented (hwwtw).

A missing edge is visible in the resolve rate. An invented one looks like a
success and pollutes `get_callers` and the graph ranks.

Answer `targetsUndecidable` with `true` only on proof: a wrong `true` hides a
real miss from the rate.

The `globalShortName` strategy of Java does not check the receiver itself. It is
not the model; those of Kotlin and Objective-C are.

Verify with a negative test: an untyped receiver, one namesake in the project,
no edge expected.
