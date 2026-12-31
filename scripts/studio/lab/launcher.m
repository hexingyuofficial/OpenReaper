#import <Cocoa/Cocoa.h>

@interface Lab : NSObject <NSApplicationDelegate>
@property(strong) NSTask *task;
@end
@implementation Lab
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSAlert *alert=[NSAlert new];
    alert.messageText=@"OpenReaper Lab · 测试环境";
    alert.informativeText=@"请确认已切换到单独的测试桌面。将打开一个 REAPER 新实例，使用独立配置和两条空白测试轨。沿用你在实验版选择的声卡，不自动播放。\n\n请勿在测试窗口中打开工作工程。请用窗口关闭按钮退出测试实例。";
    [alert addButtonWithTitle:@"启动测试版"];
    [alert addButtonWithTitle:@"取消"];
    if ([alert runModal]!=NSAlertFirstButtonReturn) { [NSApp terminate:nil]; return; }
    NSDictionary *settings = NSBundle.mainBundle.infoDictionary;
    NSString *root = settings[@"LabRoot"];
    self.task=[NSTask new];
    self.task.executableURL=[NSURL fileURLWithPath:@"/usr/bin/python3"];
    self.task.arguments=@[@"-B", settings[@"LabScript"], @"launch"];
    self.task.currentDirectoryURL=[NSURL fileURLWithPath:root];
    self.task.environment=@{@"HOME":NSHomeDirectory(),@"PATH":settings[@"LabPath"], @"LAB_WEBAPI":settings[@"LabWebAPI"],@"LANG":@"en_US.UTF-8"};
    NSString *log=[root stringByAppendingPathComponent:[@"evidence/" stringByAppendingString:NSUUID.UUID.UUIDString]];
    [[NSFileManager defaultManager] createFileAtPath:log contents:nil attributes:@{NSFilePosixPermissions:@0600}];
    NSFileHandle *out=[NSFileHandle fileHandleForWritingAtPath:log];
    self.task.standardOutput=out;
    self.task.standardError=out;
    self.task.terminationHandler=^(NSTask *task) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if(task.terminationStatus) {
                NSAlert *msg=[NSAlert new];
                msg.messageText=@"实验环境未通过启动检查";
                msg.informativeText=[NSString stringWithContentsOfFile:log encoding:NSUTF8StringEncoding error:nil] ?: @"请检查实验目录";
                [msg runModal];
            }
            [NSApp terminate:nil];
        });
    };
    NSError *err=nil;
    if(![self.task launchAndReturnError:&err]){
        [[NSAlert alertWithError:err] runModal];
        [NSApp terminate:nil];
    }
}
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    if (self.task.running) { [self.task terminate]; return NSTerminateCancel; }
    return NSTerminateNow;
}
@end
int main(void) {
    @autoreleasepool {
        NSApplication *app=[NSApplication sharedApplication];
        Lab *delegate=[Lab new];
        app.delegate=delegate;
        [app run];
    }
    return 0;
}
