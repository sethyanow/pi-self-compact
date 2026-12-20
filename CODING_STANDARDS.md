# Coding standards

## Scope and design

Build the requested behavior through its callers, adapters, fixtures and tests. Keep one implementation per concern. Extend the module that owns it. A second path for the same job is a defect. Preserve validation, error handling, accessibility and performance. Bound work and memory for growing inputs.

Use the domain's vocabulary. Parse external data where it enters the app. Carry the validated type inward and handle a failure where its meaning is known.

## Code smells

Avoid these smells in the code you write or change.

- **Mysterious Name**: a function, variable, or type whose name doesn't reveal what it does or holds. → rename it; if no honest name comes, the design's murky.
- **Duplicated Code**: the same logic shape appears in more than one hunk or file in the change. → extract the shared shape, call it from both.
- **Feature Envy**: a method that reaches into another object's data more than its own. → move the method onto the data it envies.
- **Data Clumps**: the same few fields or params keep travelling together (a type wanting to be born). → bundle them into one type, pass that.
- **Primitive Obsession**: a primitive or string standing in for a domain concept that deserves its own type. → give the concept its own small type.
- **Repeated Switches**: the same `switch`/`if`-cascade on the same type recurs across the change. → replace with polymorphism, or one map both sites share.
- **Shotgun Surgery**: one logical change forces scattered edits across many files in the diff. → gather what changes together into one module.
- **Divergent Change**: one file or module is edited for several unrelated reasons. → split so each module changes for one reason.
- **Speculative Generality**: abstraction, parameters, or hooks added for needs the spec doesn't have. → delete it; inline back until a real need shows.
- **Message Chains**: long `a.b().c().d()` navigation the caller shouldn't depend on. → hide the walk behind one method on the first object.
- **Middle Man**: a class or function that mostly just delegates onward. → cut it, call the real target direct.
- **Refused Bequest**: a subclass or implementer that ignores or overrides most of what it inherits. → drop the inheritance, use composition.

Fix a smell in code the change touches. Do not refactor unrelated code for it.

## Tests and proof

Start from a behavior the story requires. Test it at the lowest public interface that would reveal a break. For a bug fix, keep the test that fails for the original fault. No tautological tests.

- Test feature rules in the core. Cover each case, combination and refusal. Pass time into the core as a value.
- Test each adapter's requests, replies, refusals and format conversions in a narrow integration test.
- Exercise cooperating components together for persistence and protocols. Stub external systems. Keep owned collaborators real.
- Test argument parsing at the parser. Run the CLI for the output or exit status a caller gets.
- Drive the running product for claims about user input, rendering or wall-clock timing. Capture the visible result.
- Use a broad-stack test for a connection that could break while every lower test still passes. Assert the outcome that requires the parts to work together. Leave individual cases to the lower tests.
- Use few broad-stack tests. One can cover a connection shared by several stories. When two tests prove the same thing, keep the lower one.
- Agree on what a new test boundary proves. Avoid production entry points added for tests.

## Documentation

Verify changed claims against the implementation and the running product. Correct the owning paragraph in the same change. Do not add doc pages, README sections or agent-doc entries the task did not ask for. Keep the README user-facing and under 50 lines.
