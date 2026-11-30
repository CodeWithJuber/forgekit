# Systems Engineering Playbook

## Boundary diagnosis

Locate the limiting resource and failure regime: CPU, memory bandwidth, cache, storage, network bandwidth or bisection, serialization, locks, consensus, queueing, backpressure, tail amplification, or operational complexity. Distinguish an algorithmic bottleneck from deployment, observability, and workload artifacts.

Build a back-of-envelope ceiling before proposing optimization. Use roofline, Little's Law, Amdahl's Law, quorum latency, or capacity models only with explicit assumptions and units.

## Frontier ideation

Consider separating control and data planes, changing placement or ownership, batching versus streaming, relaxing consistency only where the domain permits, zero-copy paths, deterministic simulation, adaptive backpressure, and designs that degrade safely under faults. Challenge whether the workload, consistency requirement, or coordination point is truly fixed.

## Minimum kill test

1. Define a reproducible workload, warm-up, duration, dataset size, environment, baseline, and correctness oracle.
2. Measure distributions and tail behavior (including p99/p99.9 where meaningful), throughput, saturation, and resource use—not averages alone.
3. Run an ablation that isolates the proposed mechanism and compare against a tuned baseline under equivalent reliability and consistency guarantees.
4. Inject relevant crash, delay, partition, duplication, reordering, overload, and recovery faults. Test Byzantine assumptions only if the system claims to tolerate them.
5. State the CAP/PACELC or other trade-off actually incurred; do not present a consistency or durability reduction as a free performance win.

Include a failure threshold before testing: for example, reject the proposal if its median gain disappears at the target tail percentile, correctness oracle fails once, or recovery exceeds the stated objective.

## Evidence requirements

Record code/configuration revisions, hardware, topology, runtime versions, seeds, raw logs, and repeated-run variance. Never fabricate benchmark results or claim production readiness from a local synthetic test. Security, privacy, migration, and rollback requirements remain part of correctness.
