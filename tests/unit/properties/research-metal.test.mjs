import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {after, before} from 'node:test';
import {mkdir, mkdtemp, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {promisify} from 'node:util';
import {fc, asyncProperty} from '../../property-support.mjs';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const exec = promisify(execFile);
let runResearchProcess, root, cacheRoot, executable;
before(async () => {
  ({runResearchProcess} = await importTypeScriptModule('src/main/plugins/research/process-runner.ts', {platform: 'node'}));
  root = await realpath(await mkdtemp('/private/tmp/roc-property-metal-'));
  cacheRoot = await realpath((await exec('/usr/bin/getconf', ['DARWIN_USER_CACHE_DIR'])).stdout.trim());
  executable = join(root, 'metal');
  const source = join(root, 'metal.m');
  await writeFile(source, `
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
extern int _set_user_dir_suffix(const char *);
typedef char *(*issue_fn)(const char *, const char *, unsigned int);
int main(int argc, char **argv) { @autoreleasepool {
  if (argc != 7 || _set_user_dir_suffix(argv[1]) != 1) return 2;
  void *sandbox = dlopen("/usr/lib/libsandbox.1.dylib", RTLD_NOW);
  issue_fn issue = (issue_fn)dlsym(sandbox, "sandbox_extension_issue_file");
  if (!issue) return 3;
  char *inside = issue("com.apple.app-sandbox.read-write", argv[2], 0);
  char *outside = issue("com.apple.app-sandbox.read-write", argv[3], 0);
  printf("cacheExtension=%d outsideExtension=%d\\n", inside != NULL, outside != NULL);
  free(inside); free(outside); fflush(stdout);
  if (strcmp(argv[4], "extensions") == 0) return 0;
  const int count = atoi(argv[5]), bias = atoi(argv[6]);
  if (count < 1 || count > 128 || bias < 0 || bias > 100) return 4;
  id<MTLDevice> device = MTLCreateSystemDefaultDevice();
  if (!device) return 5;
  NSString *source = [NSString stringWithFormat:@"#include <metal_stdlib>\\nusing namespace metal; kernel void squares(device float *out [[buffer(0)]], uint i [[thread_position_in_grid]]) { uint n=i+%d; out[i]=float(n*n); }", bias];
  NSError *error = nil;
  id<MTLLibrary> library = [device newLibraryWithSource:source options:nil error:&error];
  if (!library) { fprintf(stderr, "%s\\n", [[error description] UTF8String]); return 6; }
  id<MTLComputePipelineState> pipeline = [device newComputePipelineStateWithFunction:[library newFunctionWithName:@"squares"] error:&error];
  if (!pipeline) return 7;
  id<MTLBuffer> output = [device newBufferWithLength:count*sizeof(float) options:MTLResourceStorageModeShared];
  id<MTLCommandQueue> queue = [device newCommandQueue];
  id<MTLCommandBuffer> command = [queue commandBuffer];
  id<MTLComputeCommandEncoder> encoder = [command computeCommandEncoder];
  [encoder setComputePipelineState:pipeline]; [encoder setBuffer:output offset:0 atIndex:0];
  [encoder dispatchThreads:MTLSizeMake(count,1,1) threadsPerThreadgroup:MTLSizeMake(count,1,1)];
  [encoder endEncoding]; [command commit]; [command waitUntilCompleted];
  if (command.status != MTLCommandBufferStatusCompleted) return 8;
  float *values = output.contents;
  for (int i=0; i<count; i++) if (values[i] != (float)((i+bias)*(i+bias))) return 9;
  printf("kernelVerified=%d bias=%d\\n", count, bias); return 0;
} }
`);
  await exec('/usr/bin/clang', ['-fobjc-arc', source, '-framework', 'Foundation', '-framework', 'Metal', '-o', executable], {timeout: 30000});
});
after(async () => {if (root) await rm(root, {recursive: true, force: true});});

async function fixture(count, bias) {
  const output = await mkdtemp(join(root, 'output-')), cache = await mkdtemp(join(cacheRoot, 'roc-property-metal-'));
  return {output, cache, request: {
    command: executable, args: [basename(cache), cache, output, 'compile', `${count}`, `${bias}`], cwd: output,
    readablePaths: [executable, '/usr/lib', '/System/Library'], writablePaths: [output, cache],
    environment: {PATH: '/usr/bin:/bin', HOME: output, TMPDIR: output}, timeoutMs: 30000,
    resourceLimits: {mode: 'monitored', cpuTimeMs: 30000, maxResidentBytes: 512 * 1024 ** 2},
    admission: {projectId: 'metal-property', resourceClass: 'parse', priority: 'user'},
    allowGpuAcceleration: true, metalCompilerCachePath: cache, networkAccess: 'none',
    writeLimits: [output, cache].map(path => ({path, maxFileBytes: 64 * 1024 ** 2, maxTotalBytes: 128 * 1024 ** 2, maxFiles: 500, maxEntries: 1000}))
  }};
}
async function cleanup(f) {await Promise.all([f.cache, f.output].map(path => rm(path, {recursive: true, force: true})));}

asyncProperty(['1557605'], 'generated Metal kernels execute inside their scoped compiler cache while other writable paths cannot receive extensions',
  [fc.integer({min: 1, max: 128}), fc.integer({min: 0, max: 100})], async (count, bias) => {
    const f = await fixture(count, bias);
    try {
      const denied = await runResearchProcess({...f.request, args: f.request.args.map((arg, i) => i === 3 ? 'extensions' : arg), metalCompilerCachePath: undefined});
      assert.equal(denied.exitCode, 0, denied.stderr); assert.match(denied.stdout, /cacheExtension=0 outsideExtension=0/u);
      const allowed = await runResearchProcess(f.request);
      assert.equal(allowed.exitCode, 0, allowed.stderr); assert.match(allowed.stdout, /cacheExtension=1 outsideExtension=0/u);
      assert.ok(allowed.stdout.includes(`kernelVerified=${count} bias=${bias}`));
    } finally {await cleanup(f);}
  }, {numRuns: 5, timeout: 180000});

asyncProperty(['1557605'], 'generated Metal compiler lock exceptions stay inside the owned cache and ordinary jobs cannot request them',
  [fc.constantFrom('cache-escape', 'output-link'), fc.array(fc.constantFrom(...'0123456789abcdef'), {minLength: 1, maxLength: 16}).map(xs => xs.join(''))],
  async (damage, suffix) => {
    const f = await fixture(1, 0); f.request.args[3] = 'extensions';
    try {
      await assert.rejects(runResearchProcess({...f.request, allowGpuAcceleration: false}), /research_process_metal_cache_policy_invalid/u);
      await assert.rejects(runResearchProcess({...f.request, metalCompilerCachePath: root}), /research_process_metal_cache_policy_invalid/u);
      const base = damage === 'output-link' ? f.output : join(f.cache, 'com.apple.metalfe', suffix);
      await mkdir(base, {recursive: true});
      const target = join(damage === 'output-link' ? f.output : root, `monolithic_metal.pcm.lock-${suffix}`);
      await symlink(target, join(base, 'monolithic_metal.pcm.lock'));
      await assert.rejects(runResearchProcess(f.request), /research_process_write_limit/u);
    } finally {await cleanup(f);}
  }, {numRuns: 8});
