using BenchmarkDotNet.Running;

// In process: BenchmarkDotNet 0.15.8, the latest stable release, cannot generate a project for .NET 11 yet.
BenchmarkSwitcher.FromAssembly(typeof(Program).Assembly).Run([.. args, "--inProcess"]);
