#include <CoreAudio/CoreAudio.h>
#include <CoreFoundation/CoreFoundation.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
int main(int argc,char **argv) {
 if(argc!=2) return 2;
 pid_t pid=atoi(argv[1]);
 if(pid<2) return 2;
 AudioObjectPropertyAddress a={kAudioHardwarePropertyTranslatePIDToProcessObject,kAudioObjectPropertyScopeGlobal,0};
 AudioObjectID proc=0;
 UInt32 size=sizeof proc;
 if(AudioObjectGetPropertyData(kAudioObjectSystemObject,&a,sizeof pid,&pid,&size,&proc) || !proc) return 2;
 UInt32 running=0; size=sizeof running;
 a.mSelector=kAudioProcessPropertyIsRunning;
 if(AudioObjectGetPropertyData(proc,&a,0,NULL,&size,&running))return 2;
 printf("running=%u\n",running);
 int found=0;
 for(int i=0;i<2;i++){
   AudioObjectPropertyAddress devices={kAudioProcessPropertyDevices,i?kAudioObjectPropertyScopeOutput:kAudioObjectPropertyScopeInput,0};
   AudioObjectID ids[32]; size=sizeof ids;
   if(AudioObjectGetPropertyData(proc,&devices,0,NULL,&size,ids)) return 2;
   printf("%s:",i?"out":"in");
   for(int j=0;j<size/sizeof(*ids);j++){
     AudioObjectPropertyAddress prop={kAudioObjectPropertyName,kAudioObjectPropertyScopeGlobal,0};
     CFStringRef name=NULL; UInt32 n=sizeof name; char buffer[256];
     if(AudioObjectGetPropertyData(ids[j],&prop,0,NULL,&n,&name)||!name) return 2;
     if(!CFStringGetCString(name,buffer,sizeof buffer,kCFStringEncodingUTF8))return 2;
     CFRelease(name); printf(" %s",buffer);
     if(strcmp(buffer,"BlackHole 2ch")){puts("");return 1;}
     found|=1<<i;
   }
   puts("");
 }
 return (found&2)?0:(!found && !running ? 3 : 2);
}
