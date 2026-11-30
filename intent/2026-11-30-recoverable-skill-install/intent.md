# Intent: Recoverable skill install

`forge skills add` stopped part-way (a 100-second runner limit) in a fresh project, after the first of two skills. The retry called the finished folder an "existing unmanaged folder", installed the other skill and exited 1, although all 26 files matched a clean install byte for byte. An interrupted install must be resumable without ever overwriting a person's files.
